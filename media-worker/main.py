import os
import subprocess
import tempfile
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import boto3
import requests
from botocore.config import Config
from pymongo import MongoClient, ReturnDocument

MAX_DURATION_SECONDS = 5 * 60 * 60
AUDIO_CHUNK_SECONDS = 600
MAX_TRANSCRIPTION_BYTES = 20 * 1024 * 1024
LEASE_MINUTES = 90
POLL_SECONDS = 5

mongo_client = MongoClient(
    os.environ["MONGODB_URI"],
    serverSelectionTimeoutMS=15000,
    connectTimeoutMS=15000,
    retryWrites=True,
)
mongo_db_name = os.getenv("MONGODB_DB_NAME")
mongo_db = mongo_client[mongo_db_name] if mongo_db_name else mongo_client.get_default_database(default="notemap")
jobs = mongo_db["mediajobs"]

account_id = os.environ["R2_ACCOUNT_ID"]
s3 = boto3.client(
    "s3",
    endpoint_url=f"https://{account_id}.r2.cloudflarestorage.com",
    aws_access_key_id=os.environ["R2_ACCESS_KEY_ID"],
    aws_secret_access_key=os.environ["R2_SECRET_ACCESS_KEY"],
    region_name="auto",
    config=Config(signature_version="s3v4", s3={"addressing_style": "path"}),
)


def utcnow():
    return datetime.now(timezone.utc)


def update_job(job_id, **fields):
    fields["updatedAt"] = utcnow()
    fields["leaseUntil"] = utcnow() + timedelta(minutes=LEASE_MINUTES)
    jobs.update_one({"jobId": job_id}, {"$set": fields})


def run(command):
    result = subprocess.run(command, capture_output=True, text=True)
    if result.returncode:
        raise RuntimeError((result.stderr or "Media processing command failed")[-3000:])
    return result.stdout.strip()


def probe_duration(path):
    value = run([
        "ffprobe", "-v", "error", "-show_entries", "format=duration",
        "-of", "default=noprint_wrappers=1:nokey=1", path
    ])
    duration = float(value)
    if duration <= 0 or duration > MAX_DURATION_SECONDS:
        raise ValueError("Media duration must be between 1 second and 5 hours.")
    return duration


def transcribe_audio(path, language, job_id):
    providers = [
        ("Groq", os.getenv("GROQ_API_KEY"), "https://api.groq.com/openai/v1/audio/transcriptions",
         os.getenv("GROQ_TRANSCRIPTION_MODEL", "whisper-large-v3-turbo")),
        ("OpenAI", os.getenv("OPENAI_API_KEY"), "https://api.openai.com/v1/audio/transcriptions",
         os.getenv("OPENAI_TRANSCRIPTION_MODEL", "whisper-1")),
    ]
    providers = [provider for provider in providers if provider[1]]
    if not providers:
        raise RuntimeError("Configure GROQ_API_KEY or OPENAI_API_KEY on the Railway worker.")

    transcripts = []
    with tempfile.TemporaryDirectory() as temp:
        pattern = str(Path(temp) / "audio-%03d.mp3")
        run([
            "ffmpeg", "-y", "-i", path, "-vn", "-ac", "1", "-ar", "16000", "-b:a", "64k",
            "-f", "segment", "-segment_time", str(AUDIO_CHUNK_SECONDS),
            "-reset_timestamps", "1", pattern
        ])
        chunks = sorted(Path(temp).glob("audio-*.mp3"))
        for index, chunk in enumerate(chunks):
            if chunk.stat().st_size > MAX_TRANSCRIPTION_BYTES:
                raise RuntimeError("An audio segment exceeded the transcription provider's safe upload size.")
            errors = []
            for name, key, endpoint, model in providers:
                try:
                    update_job(job_id, stage="audio-transcription", audioChunksProcessed=index)
                    with chunk.open("rb") as audio_file:
                        response = requests.post(
                            endpoint,
                            headers={"Authorization": f"Bearer {key}"},
                            files={"file": (chunk.name, audio_file, "audio/mpeg")},
                            data={"model": model, **({"language": language} if language else {})},
                            timeout=240,
                        )
                    response.raise_for_status()
                    text = str(response.json().get("text", "")).strip()
                    if text:
                        transcripts.append(f"[Audio segment {index + 1}]\\n{text}")
                        break
                    errors.append(f"{name} returned empty text")
                except Exception as exc:
                    errors.append(f"{name}: {exc}")
            else:
                raise RuntimeError("Audio transcription failed: " + " | ".join(errors))
    return "\\n\\n".join(transcripts)


def extract_and_ocr_frames(path, job_id, bucket_name):
    lines = []
    with tempfile.TemporaryDirectory() as temp:
        pattern = str(Path(temp) / "frame-%06d.jpg")
        run([
            "ffmpeg", "-hide_banner", "-loglevel", "error", "-i", path,
            "-vf", "fps=1,scale='min(1280,iw)':-2", "-q:v", "5", "-vsync", "0", pattern
        ])
        frames = sorted(Path(temp).glob("frame-*.jpg"))
        total = len(frames)
        if total > MAX_DURATION_SECONDS + 1:
            raise RuntimeError("Frame extraction exceeded the 5-hour / 1-FPS safety limit.")
        for index, frame in enumerate(frames):
            timestamp = index
            try:
                text = run(["tesseract", str(frame), "stdout", "-l", "eng+hin", "--psm", "6"])
            except Exception as exc:
                text = f"[OCR failed for this frame: {exc}]"
            if text.strip():
                lines.append(
                    f"[{timestamp // 3600:02d}:{(timestamp % 3600) // 60:02d}:{timestamp % 60:02d}]\\n{text.strip()}"
                )
            if index % 30 == 0 or index + 1 == total:
                update_job(
                    job_id,
                    framesProcessed=index + 1,
                    totalFrames=total,
                    progressPercent=round(10 + 85 * (index + 1) / max(total, 1), 1),
                    stage="frame-ocr",
                )
    return "\\n\\n".join(lines)


def process_job(job):
    job_id = job["jobId"]
    bucket_name = job["bucket"]
    object_name = job["object"]
    language = str(job.get("language", ""))[:12]
    update_job(job_id, status="processing", stage="download", progressPercent=0, startedAt=utcnow())

    source_key = object_name
    with tempfile.TemporaryDirectory() as temp:
        suffix = ".audio" if str(job.get("contentType", "")).startswith("audio/") else ".video"
        local_path = str(Path(temp) / ("source" + suffix))
        s3.download_file(bucket_name, source_key, local_path)
        duration = probe_duration(local_path)
        update_job(job_id, durationSeconds=duration, stage="audio-transcription", progressPercent=2)

        audio_stream = run([
            "ffprobe", "-v", "error", "-select_streams", "a:0",
            "-show_entries", "stream=codec_type", "-of", "csv=p=0", local_path
        ])
        audio_text = transcribe_audio(local_path, language, job_id) if audio_stream else ""
        if str(job.get("contentType", "")).startswith("audio/") and not audio_text:
            raise RuntimeError("No audio stream or speech could be extracted from this file.")

        update_job(job_id, stage="frame-ocr", progressPercent=10, audioCharacters=len(audio_text))
        visual_text = ""
        if str(job.get("contentType", "")).startswith("video/"):
            visual_text = extract_and_ocr_frames(local_path, job_id, bucket_name)

        combined = "\\n\\n".join(part for part in [
            "## Audio transcript\\n" + audio_text if audio_text else "",
            "## Frame-by-frame OCR (one frame per second)\\n" + visual_text if visual_text else "",
        ] if part)
        output_name = f"media-results/{job_id}.md"
        s3.put_object(
            Bucket=bucket_name,
            Key=output_name,
            Body=combined.encode("utf-8"),
            ContentType="text/markdown; charset=utf-8",
        )
        jobs.update_one(
            {"jobId": job_id},
            {"$set": {
                "status": "completed",
                "stage": "completed",
                "progressPercent": 100,
                "outputObject": output_name,
                "transcriptCharacters": len(audio_text),
                "ocrCharacters": len(visual_text),
                "completedAt": utcnow(),
                "updatedAt": utcnow(),
            }, "$unset": {"leaseUntil": ""}},
        )


def claim_job():
    now = utcnow()
    return jobs.find_one_and_update(
        {
            "$or": [
                {"status": "queued"},
                {"status": "processing", "leaseUntil": {"$lt": now}},
            ]
        },
        {
            "$set": {
                "status": "processing",
                "stage": "claimed",
                "leaseUntil": now + timedelta(minutes=LEASE_MINUTES),
                "updatedAt": now,
            },
            "$inc": {"attempts": 1},
        },
        sort=[("createdAt", 1)],
        return_document=ReturnDocument.AFTER,
    )


def main():
    print("NoteMap Railway media worker started; polling MongoDB queue.", flush=True)
    while True:
        job = None
        try:
            job = claim_job()
            if not job:
                time.sleep(POLL_SECONDS)
                continue
            print(f"Processing media job {job['jobId']} (attempt {job.get('attempts', 1)}).", flush=True)
            process_job(job)
            print(f"Completed media job {job['jobId']}.", flush=True)
        except Exception as exc:
            if job:
                message = str(exc)[:1200]
                if int(job.get("attempts", 1)) < 2:
                    jobs.update_one(
                        {"jobId": job["jobId"]},
                        {"$set": {
                            "status": "queued",
                            "stage": "retry-queued",
                            "error": message,
                            "updatedAt": utcnow(),
                        }, "$unset": {"leaseUntil": ""}},
                    )
                    print(f"Job {job['jobId']} failed; queued one retry: {message}", flush=True)
                else:
                    jobs.update_one(
                        {"jobId": job["jobId"]},
                        {"$set": {
                            "status": "failed",
                            "stage": "failed",
                            "error": message,
                            "updatedAt": utcnow(),
                        }, "$unset": {"leaseUntil": ""}},
                    )
                    print(f"Job {job['jobId']} failed permanently: {message}", flush=True)
            else:
                print(f"Worker queue error: {exc}", flush=True)
                time.sleep(POLL_SECONDS)


if __name__ == "__main__":
    main()
