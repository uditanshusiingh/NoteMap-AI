import argparse
import base64
import binascii
import html
import os
import re
import socket
import ipaddress
import subprocess
import tempfile
import time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from faster_whisper import WhisperModel
from pymongo import MongoClient, ReturnDocument
from yt_dlp import YoutubeDL

MONGODB_URI = os.environ["MONGODB_URI"]
DB_NAME = os.getenv("MONGODB_DB_NAME")
POLL_SECONDS = max(1, int(os.getenv("NOTEMAP_MEDIA_POLL_SECONDS", "3")))
LOCK_MINUTES = max(30, int(os.getenv("NOTEMAP_MEDIA_LOCK_MINUTES", "60")))
MAX_ATTEMPTS = 3
MAX_VIDEO_SECONDS = 5 * 60 * 60
MAX_TRANSCRIPT_CHARS = 90_000
MODEL_NAME = os.getenv("NOTEMAP_WHISPER_MODEL", "base")
WORKER_ID = os.getenv("RAILWAY_REPLICA_ID") or str(uuid.uuid4())

client = MongoClient(MONGODB_URI, serverSelectionTimeoutMS=15000, connectTimeoutMS=15000)
database = client[DB_NAME] if DB_NAME else client.get_default_database()
jobs = database["mediajobs"]
users = database["users"]
cache = database["youtube_transcript_cache"]
worker_status = database["worker_status"]
model = None

jobs.create_index([("status", 1), ("createdAt", 1)])
jobs.create_index([("expiresAt", 1)], expireAfterSeconds=0)
cache.create_index("videoId", unique=True)
cache.create_index([("expiresAt", 1)], expireAfterSeconds=0)


def now():
    return datetime.now(timezone.utc)


def set_progress(job, stage, percent):
    jobs.update_one(
        {"_id": job["_id"], "status": "processing", "workerId": WORKER_ID},
        {"$set": {"stage": stage, "progressPercent": min(99, max(1, percent)),
                  "lockedAt": now(), "updatedAt": now()}}
    )


def release_user_slot(job):
    result = jobs.update_one(
        {"_id": job["_id"], "activeSlotReleased": {"$ne": True}},
        {"$set": {"activeSlotReleased": True, "updatedAt": now()}}
    )
    if result.modified_count:
        users.update_one(
            {"_id": job["userId"], "activeMediaJobs": {"$gt": 0}},
            {"$inc": {"activeMediaJobs": -1}}
        )


def claim_job(job_id=None):
    current = now()
    stale = current - timedelta(minutes=LOCK_MINUTES)
    exhausted = jobs.find({"status": "processing", "lockedAt": {"$lt": stale},
                           "attempts": {"$gte": MAX_ATTEMPTS}})
    for expired in exhausted:
        jobs.update_one(
            {"_id": expired["_id"], "status": "processing", "attempts": {"$gte": MAX_ATTEMPTS}},
            {"$set": {"status": "failed", "stage": "Worker lease expired",
                      "error": "The cloud worker stopped before this job could finish. Please retry.",
                      "lockedAt": None, "workerId": "", "updatedAt": current}}
        )
        release_user_slot(expired)
    query = {
        "attempts": {"$lt": MAX_ATTEMPTS},
        "$or": [
            {"status": "queued"},
            {"status": "processing", "lockedAt": {"$lt": stale}}
        ]
    }
    if job_id:
        query["jobId"] = job_id
    return jobs.find_one_and_update(
        query,
        {"$set": {"status": "processing", "stage": "Starting cloud transcription",
                  "workerId": WORKER_ID, "lockedAt": current, "updatedAt": current},
         "$inc": {"attempts": 1}},
        sort=[("createdAt", 1)],
        return_document=ReturnDocument.AFTER
    )


def get_video_id(value):
    parsed = urlparse(str(value or "").strip())
    host = (parsed.hostname or "").lower()
    if host not in {"youtu.be", "youtube.com", "www.youtube.com", "m.youtube.com"}:
        return None
    if host == "youtu.be":
        video_id = parsed.path.strip("/").split("/")[0]
    elif parsed.path == "/watch":
        video_id = parse_qs(parsed.query).get("v", [""])[0]
    else:
        parts = [part for part in parsed.path.split("/") if part]
        video_id = parts[1] if len(parts) > 1 and parts[0] in {"shorts", "embed", "live"} else ""
    return video_id if re.fullmatch(r"[A-Za-z0-9_-]{11}", video_id) else None


def validate_public_video_url(value):
    parsed = urlparse(str(value or "").strip())
    host = (parsed.hostname or "").rstrip(".").lower()
    if (parsed.scheme != "https" or not host or parsed.username or parsed.password
            or parsed.port or len(value) > 4096 or host == "localhost"
            or "." not in host or host.endswith((".local", ".internal"))):
        raise ValueError("Enter a public HTTPS video URL. Private or local URLs are not supported.")
    try:
        addresses = {item[4][0] for item in socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)}
        if not addresses or any(not ipaddress.ip_address(address).is_global for address in addresses):
            raise ValueError("This video host does not resolve to a public internet address.")
    except socket.gaierror as exc:
        raise ValueError("The video host could not be resolved.") from exc


def parse_subtitles(path):
    raw = path.read_text(encoding="utf-8", errors="replace")
    lines, previous = [], ""
    for line in raw.splitlines():
        value = line.strip()
        if not value or value.upper().startswith(("WEBVTT", "NOTE", "STYLE", "REGION")):
            continue
        if re.fullmatch(r"\d+", value) or "-->" in value:
            continue
        value = html.unescape(re.sub(r"<[^>]+>", "", value))
        value = re.sub(r"\s+", " ", value).strip()
        if value and value != previous:
            lines.append(value)
            previous = value
    return " ".join(lines).strip()


def get_whisper():
    global model
    if model is None:
        model = WhisperModel(
            MODEL_NAME, device="cpu", compute_type="int8",
            cpu_threads=min(6, max(2, (os.cpu_count() or 4) - 1))
        )
    return model


def load_youtube_cookies(folder):
    """Load an optional Netscape-format cookie export from a deployment secret."""
    encoded = os.getenv("YOUTUBE_COOKIES_BASE64", "").strip()
    if not encoded:
        return None
    try:
        cookie_bytes = base64.b64decode(encoded, validate=True)
        cookie_text = cookie_bytes.decode("utf-8")
    except (binascii.Error, UnicodeDecodeError) as exc:
        raise RuntimeError("YOUTUBE_COOKIES_BASE64 is invalid. Re-export YouTube cookies in Netscape format and store the base64-encoded file as a deployment secret.") from exc
    if "youtube.com" not in cookie_text.lower() or not cookie_text.lstrip().startswith("#"):
        raise RuntimeError("YOUTUBE_COOKIES_BASE64 must contain a Netscape-format YouTube cookies.txt export.")
    cookie_path = folder / "youtube-cookies.txt"
    cookie_path.write_bytes(cookie_bytes)
    cookie_path.chmod(0o600)
    return str(cookie_path)


def extract_transcript(video_url, job):
    validate_public_video_url(video_url)
    video_id = get_video_id(video_url)
    if video_id:
        cached = cache.find_one({"videoId": video_id, "expiresAt": {"$gt": now()}})
        if cached and len(cached.get("transcript", "")) >= 80:
            set_progress(job, "Using cached public transcript", 95)
            return cached["transcript"], "shared public-caption cache"

    with tempfile.TemporaryDirectory(prefix="notemap-cloud-") as temporary:
        folder = Path(temporary)
        cookie_file = load_youtube_cookies(folder) if video_id else None
        set_progress(job, "Checking available video captions", 5)
        options = {
            "skip_download": True, "writesubtitles": True, "writeautomaticsub": True,
            "subtitleslangs": ["en.*", "hi.*", "en", "hi"], "subtitlesformat": "vtt/best",
            "outtmpl": str(folder / "captions.%(ext)s"), "noplaylist": True,
            "quiet": True, "no_warnings": True, "socket_timeout": 20,
            "retries": 1, "extractor_retries": 1
        }
        if cookie_file:
            options["cookiefile"] = cookie_file
        try:
            with YoutubeDL(options) as downloader:
                downloader.download([video_url])
        except Exception as exc:
            print("[media-worker] Caption extraction unavailable:", str(exc)[:300])

        transcript = ""
        for subtitle in list(folder.glob("*.vtt")) + list(folder.glob("*.srt")):
            transcript = parse_subtitles(subtitle)
            if len(transcript) >= 80:
                break
        source = "video-platform captions"

        if len(transcript) < 80:
            set_progress(job, "Captions unavailable; extracting accessible audio", 12)

            def reject_unsupported(info, *, incomplete):
                if info.get("is_live"):
                    return "Live streams are not supported."
                duration = info.get("duration")
                if duration and duration > MAX_VIDEO_SECONDS:
                    return "Video exceeds the five-hour processing limit."
                return None

            audio_options = {
                "format": "bestaudio/best", "outtmpl": str(folder / "audio.%(ext)s"),
                "noplaylist": True, "quiet": True, "no_warnings": True,
                "socket_timeout": 20, "retries": 2, "fragment_retries": 2,
                "max_filesize": 1024 * 1024 * 1024, "match_filter": reject_unsupported,
                "postprocessors": [{"key": "FFmpegExtractAudio", "preferredcodec": "mp3",
                                    "preferredquality": "64"}]
            }
            if cookie_file:
                audio_options["cookiefile"] = cookie_file
            with YoutubeDL(audio_options) as downloader:
                downloader.extract_info(video_url, download=True)
            audio_files = sorted(folder.glob("audio*.mp3"))
            if not audio_files:
                raise RuntimeError("No accessible audio stream or caption track was found.")
            set_progress(job, "Loading cloud speech model (first run may take longer)", 20)
            whisper = get_whisper()
            chunks_dir = folder / "chunks"
            chunks_dir.mkdir()
            pattern = str(chunks_dir / "part-%03d.mp3")
            subprocess.run([
                "ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-i", str(audio_files[0]),
                "-vn", "-ac", "1", "-ar", "16000", "-b:a", "64k", "-f", "segment",
                "-segment_time", "600", "-reset_timestamps", "1", pattern
            ], check=True, capture_output=True, text=True)
            chunks = sorted(chunks_dir.glob("part-*.mp3"))
            pieces = []
            for index, chunk in enumerate(chunks):
                set_progress(job, "Transcribing cloud audio segment " + str(index + 1) + "/" + str(len(chunks)),
                             25 + 65 * (index / max(1, len(chunks))))
                segments, _ = whisper.transcribe(
                    str(chunk), beam_size=1, best_of=1, temperature=0,
                    vad_filter=True, condition_on_previous_text=False
                )
                text = " ".join(item.text.strip() for item in segments if item.text.strip())
                if text:
                    pieces.append(text)
            transcript = " ".join(pieces).strip()
            source = "cloud Whisper transcription"

    if len(transcript) < 80:
        raise RuntimeError("No usable captions or speech transcript could be extracted.")
    if len(transcript) > MAX_TRANSCRIPT_CHARS:
        raise RuntimeError("Transcript exceeds the 90,000-character notes limit. Try a shorter video.")
    if video_id:
        cache.update_one(
            {"videoId": video_id},
            {"$set": {"transcript": transcript, "source": source,
                      "expiresAt": now() + timedelta(days=7), "updatedAt": now()},
             "$setOnInsert": {"videoId": video_id, "createdAt": now()}},
            upsert=True
        )
    return transcript, source


def process(job):
    try:
        transcript, source = extract_transcript(job["sourceUrl"], job)
        jobs.update_one(
            {"_id": job["_id"], "status": "processing", "workerId": WORKER_ID},
            {"$set": {"status": "completed", "stage": "Transcript ready",
                      "progressPercent": 100, "transcript": transcript,
                      "source": source, "completedAt": now(), "updatedAt": now(),
                      "lockedAt": None, "workerId": ""}}
        )
        release_user_slot(job)
        print("[media-worker] Completed job", job["jobId"], "source", source)
    except Exception as exc:
        message = str(exc)[:800] or "Cloud transcription failed."
        if int(job.get("attempts", 1)) < MAX_ATTEMPTS:
            jobs.update_one(
                {"_id": job["_id"], "status": "processing", "workerId": WORKER_ID},
                {"$set": {"status": "queued", "stage": "Retrying after a temporary worker error",
                          "error": message, "lockedAt": None, "workerId": "", "updatedAt": now()}}
            )
        else:
            jobs.update_one(
                {"_id": job["_id"], "status": "processing", "workerId": WORKER_ID},
                {"$set": {"status": "failed", "stage": "Transcription failed",
                          "progressPercent": 0, "error": message,
                          "lockedAt": None, "workerId": "", "updatedAt": now()}}
            )
            release_user_slot(job)
        print("[media-worker] Job failed:", job.get("jobId"), message)


def heartbeat():
    worker_status.update_one(
        {"_id": "youtube-transcription"},
        {"$set": {"lastSeenAt": now(), "workerId": WORKER_ID}},
        upsert=True
    )


def main(job_id=None):
    print("[media-worker] Started", WORKER_ID, "model", MODEL_NAME, "database", database.name)
    if job_id:
        # GitHub Actions mode: process only the requested queue item, then exit.
        heartbeat()
        for _ in range(MAX_ATTEMPTS):
            job = claim_job(job_id)
            if not job:
                current = jobs.find_one({"jobId": job_id}, {"status": 1})
                status = current.get("status") if current else "missing"
                print("[media-worker] One-shot job not claimed; current status:", status)
                # A Railway replica may have won the atomic claim race.
                return 0 if status in {"completed", "failed", "processing", "missing"} else 1
            print("[media-worker] Claimed", job.get("jobId"), "attempt", job.get("attempts"))
            process(job)
            current = jobs.find_one({"_id": job["_id"]}, {"status": 1})
            status = current.get("status") if current else "missing"
            if status == "completed":
                return 0
            if status == "failed":
                return 1
            if status != "queued":
                return 0
        return 1

    last_heartbeat = 0.0
    while True:
        if time.monotonic() - last_heartbeat >= 10:
            heartbeat()
            last_heartbeat = time.monotonic()
        job = claim_job()
        if not job:
            time.sleep(POLL_SECONDS)
            continue
        print("[media-worker] Claimed", job.get("jobId"), "attempt", job.get("attempts"))
        process(job)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="NoteMap AI YouTube transcription worker")
    parser.add_argument("--job-id", help="Process one specific queued job and exit")
    arguments = parser.parse_args()
    if arguments.job_id and not re.fullmatch(r"[0-9a-f-]{36}", arguments.job_id, re.IGNORECASE):
        parser.error("--job-id must be a valid UUID")
    raise SystemExit(main(arguments.job_id))
