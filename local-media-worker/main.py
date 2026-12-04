import html
import os
import re
import shutil
import subprocess
import tempfile
import threading
import uuid
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import PlainTextResponse
from faster_whisper import WhisperModel
from yt_dlp import YoutubeDL

MAX_VIDEO_SECONDS = 5 * 60 * 60
MAX_VIDEO_BYTES = 2 * 1024 * 1024 * 1024
MAX_AUDIO_BYTES = 30 * 1024 * 1024
UPLOAD_DIR = Path(os.getenv("NOTEMAP_LOCAL_DATA", Path.home() / ".notemap-ai" / "media"))
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
CACHE_DIR = UPLOAD_DIR / "transcripts"
CACHE_DIR.mkdir(parents=True, exist_ok=True)

app = FastAPI(title="NoteMap AI Local Media Worker")
ALLOWED_ORIGINS = {
    "https://notemap-ai.vercel.app",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
}

# Allow only this project's Vercel Preview deployment hostnames.
PREVIEW_ORIGIN_PATTERN = (
    r"^https://notemap-[a-z0-9-]+-uditsingh9939-8005s-projects\.vercel\.app$"
)

def is_allowed_origin(origin):
    return (
        origin in ALLOWED_ORIGINS
        or bool(re.fullmatch(PREVIEW_ORIGIN_PATTERN, origin))
    )

app.add_middleware(
    CORSMiddleware,
    allow_origins=list(ALLOWED_ORIGINS),
    allow_origin_regex=PREVIEW_ORIGIN_PATTERN,
    allow_credentials=False,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Content-Type"],
)

@app.middleware("http")
async def local_browser_safety(request, call_next):
    origin = request.headers.get("origin")
    if origin and not is_allowed_origin(origin):
        from fastapi.responses import JSONResponse
        return JSONResponse({"detail": "Origin is not allowed."}, status_code=403)
    response = await call_next(request)
    response.headers["Access-Control-Allow-Private-Network"] = "true"
    return response

jobs = {}
jobs_lock = threading.Lock()
model = None
model_lock = threading.Lock()


def run(command):
    result = subprocess.run(command, capture_output=True, text=True)
    if result.returncode:
        raise RuntimeError((result.stderr or "Media command failed")[-2500:])
    return result.stdout.strip()


def get_model():
    global model
    with model_lock:
        if model is None:
            # Model is downloaded once from Hugging Face and then runs locally.
            model = WhisperModel(
                os.getenv("NOTEMAP_WHISPER_MODEL", "base"),
                device="cpu",
                compute_type="int8",
                # Avoid starving the browser and other desktop apps on CPU-only PCs.
                cpu_threads=min(8, max(2, (os.cpu_count() or 4) - 1)),
            )
        return model


def set_job(job_id, **values):
    with jobs_lock:
        jobs[job_id].update(values)


def transcribe(path, job_id, progress_start=5, progress_end=90):
    whisper = get_model()
    chunks_dir = Path(tempfile.mkdtemp(prefix="notemap-audio-"))
    try:
        pattern = str(chunks_dir / "part-%03d.mp3")
        run([
            "ffmpeg", "-y", "-i", str(path), "-vn", "-ac", "1", "-ar", "16000",
            "-b:a", "64k", "-f", "segment", "-segment_time", "600",
            "-reset_timestamps", "1", pattern,
        ])
        chunks = sorted(chunks_dir.glob("part-*.mp3"))
        texts = []
        for index, chunk in enumerate(chunks):
            fraction = (index + 1) / max(1, len(chunks))
            set_job(job_id, stage=f"Transcribing audio segment {index + 1}/{len(chunks)}",
                    progressPercent=progress_start + (progress_end - progress_start) * fraction)
            segments, _ = whisper.transcribe(
                str(chunk), beam_size=1, best_of=1, temperature=0,
                vad_filter=True, condition_on_previous_text=False,
            )
            segment_text = " ".join(item.text.strip() for item in segments if item.text.strip())
            if segment_text:
                texts.append(f"[Audio segment {index + 1}]\n{segment_text}")
        return "\n\n".join(texts)
    finally:
        shutil.rmtree(chunks_dir, ignore_errors=True)


def ocr_video(path, job_id):
    duration_text = run([
        "ffprobe", "-v", "error", "-show_entries", "format=duration",
        "-of", "default=noprint_wrappers=1:nokey=1", str(path),
    ])
    duration = float(duration_text)
    if duration <= 0 or duration > MAX_VIDEO_SECONDS:
        raise ValueError("Video duration must be between 1 second and 5 hours.")

    frame_dir = Path(tempfile.mkdtemp(prefix="notemap-frames-"))
    try:
        pattern = str(frame_dir / "frame-%06d.jpg")
        run([
            "ffmpeg", "-hide_banner", "-loglevel", "error", "-i", str(path),
            "-vf", "fps=1,scale='min(1280,iw)':-2", "-q:v", "5", "-vsync", "0", pattern,
        ])
        frames = sorted(frame_dir.glob("frame-*.jpg"))
        if len(frames) > MAX_VIDEO_SECONDS + 1:
            raise RuntimeError("Frame extraction exceeded the five-hour / 1-FPS limit.")
        lines = []
        for index, frame in enumerate(frames):
            result = subprocess.run(
                ["tesseract", str(frame), "stdout", "-l", "eng+hin", "--psm", "6"],
                capture_output=True, text=True,
            )
            if result.returncode == 0 and result.stdout.strip():
                timestamp = index
                stamp = f"{timestamp // 3600:02d}:{(timestamp % 3600) // 60:02d}:{timestamp % 60:02d}"
                lines.append(f"[{stamp}]\n{result.stdout.strip()}")
            if index % 20 == 0 or index + 1 == len(frames):
                set_job(job_id, stage="OCR frame " + str(index + 1) + "/" + str(len(frames)),
                        framesProcessed=index + 1, totalFrames=len(frames),
                        progressPercent=45 + 50 * (index + 1) / max(1, len(frames)))
        return "\n\n".join(lines), duration
    finally:
        shutil.rmtree(frame_dir, ignore_errors=True)


def process(job_id, file_path, kind, result_path):
    try:
        set_job(job_id, status="processing", stage="Loading local speech model", progressPercent=2)
        audio_text = ""
        visual_text = ""
        duration = 0
        if kind == "audio":
            audio_text = transcribe(file_path, job_id)
        else:
            # Extract speech only when the video contains an audio stream.
            probe = subprocess.run([
                "ffprobe", "-v", "error", "-select_streams", "a:0",
                "-show_entries", "stream=codec_type", "-of", "csv=p=0", str(file_path),
            ], capture_output=True, text=True)
            if probe.returncode == 0 and probe.stdout.strip():
                audio_text = transcribe(file_path, job_id)
            visual_text, duration = ocr_video(file_path, job_id)

        sections = []
        if audio_text:
            sections.append("## Audio transcript\n" + audio_text)
        if visual_text:
            sections.append("## Frame-by-frame OCR (one frame per second)\n" + visual_text)
        result = "\n\n".join(sections).strip()
        if not result:
            raise RuntimeError("No readable speech or on-screen text was found.")
        result_path.write_text(result, encoding="utf-8")
        set_job(job_id, status="completed", stage="Completed", progressPercent=100,
                durationSeconds=duration, transcriptCharacters=len(audio_text),
                ocrCharacters=len(visual_text), resultPath=str(result_path))
    except Exception as exc:
        set_job(job_id, status="failed", stage="Failed", error=str(exc)[:1200])
    finally:
        file_path.unlink(missing_ok=True)


def youtube_video_id(value):
    try:
        parsed = urlparse(str(value or "").strip())
        host = (parsed.hostname or "").lower()
        if parsed.scheme != "https" or parsed.username or parsed.password or parsed.port:
            return None
        if host == "youtu.be":
            video_id = parsed.path.strip("/").split("/")[0]
        elif host in {"youtube.com", "www.youtube.com", "m.youtube.com"}:
            if parsed.path == "/watch":
                video_id = parse_qs(parsed.query).get("v", [""])[0]
            else:
                parts = [part for part in parsed.path.split("/") if part]
                video_id = parts[1] if len(parts) > 1 and parts[0] in {"shorts", "embed", "live"} else ""
        else:
            return None
        return video_id if re.fullmatch(r"[A-Za-z0-9_-]{11}", video_id) else None
    except (TypeError, ValueError):
        return None


def validate_youtube_url(value):
    return youtube_video_id(value) is not None


def load_cached_transcript(video_id):
    cache_path = CACHE_DIR / f"{video_id}.txt"
    try:
        transcript = cache_path.read_text(encoding="utf-8")
        return transcript if len(transcript.strip()) >= 80 else None
    except OSError:
        return None


def save_cached_transcript(video_id, transcript):
    if len(transcript.strip()) < 80:
        return
    cache_path = CACHE_DIR / f"{video_id}.txt"
    temporary_path = CACHE_DIR / f"{video_id}.{uuid.uuid4().hex}.tmp"
    try:
        temporary_path.write_text(transcript, encoding="utf-8")
        temporary_path.replace(cache_path)
    finally:
        temporary_path.unlink(missing_ok=True)


def parse_vtt(path):
    raw = path.read_text(encoding="utf-8", errors="replace")
    lines = []
    previous = ""
    for line in raw.splitlines():
        value = line.strip()
        if not value or value.upper().startswith(("WEBVTT", "NOTE", "STYLE", "REGION")):
            continue
        if re.fullmatch(r"\d+", value) or "-->" in value:
            continue
        value = re.sub(r"<[^>]+>", "", value)
        value = html.unescape(value)
        value = re.sub(r"\s+", " ", value).strip()
        if value and value != previous:
            lines.append(value)
            previous = value
    return " ".join(lines).strip()


def process_youtube(job_id, video_url, result_path):
    temp_dir = Path(tempfile.mkdtemp(prefix="notemap-youtube-"))
    try:
        video_id = youtube_video_id(video_url)
        cached_transcript = load_cached_transcript(video_id) if video_id else None
        if cached_transcript:
            result_path.write_text("## YouTube transcript\\n" + cached_transcript, encoding="utf-8")
            set_job(job_id, status="completed", stage="Transcript cache hit", progressPercent=100,
                    transcriptCharacters=len(cached_transcript), source="local transcript cache",
                    resultPath=str(result_path))
            return

        set_job(job_id, status="processing", stage="Checking YouTube captions", progressPercent=5)
        subtitle_options = {
            "skip_download": True, "writesubtitles": True, "writeautomaticsub": True,
            "subtitleslangs": ["en.*", "hi.*", "en", "hi"], "subtitlesformat": "vtt/best",
            "outtmpl": str(temp_dir / "youtube-source.%(ext)s"), "noplaylist": True,
            "quiet": True, "no_warnings": True, "socket_timeout": 15,
            "retries": 1, "extractor_retries": 1,
        }
        try:
            with YoutubeDL(subtitle_options) as downloader:
                downloader.download([video_url])
        except Exception as exc:
            set_job(job_id, stage="yt-dlp captions unavailable; trying audio", captionAttemptError=str(exc)[:300])

        subtitle_files = sorted(temp_dir.glob("*.vtt")) + sorted(temp_dir.glob("*.srt"))
        transcript_text = ""
        for subtitle_file in subtitle_files:
            transcript_text = parse_vtt(subtitle_file)
            if len(transcript_text) >= 80:
                break

        source = "yt-dlp subtitles"
        if len(transcript_text) < 80:
            set_job(job_id, stage="yt-dlp: extracting permitted audio with FFmpeg", progressPercent=12)
            def reject_unsupported(info, *, incomplete):
                duration = info.get("duration")
                if info.get("is_live"):
                    return "Live streams are not supported for automatic transcription."
                if duration and duration > MAX_VIDEO_SECONDS:
                    return "Video duration exceeds the five-hour local processing limit."
                return None

            def track_audio_download(data):
                if data.get("status") == "downloading":
                    downloaded = data.get("downloaded_bytes") or 0
                    total = data.get("total_bytes") or data.get("total_bytes_estimate") or 0
                    fraction = min(1.0, downloaded / total) if total else 0
                    set_job(job_id, stage="Downloading YouTube audio",
                            progressPercent=12 + 7 * fraction,
                            downloadedBytes=downloaded, totalBytes=total or None)
                elif data.get("status") == "finished":
                    set_job(job_id, stage="Preparing audio for transcription", progressPercent=20)

            audio_options = {
                "format": "bestaudio/best",
                "outtmpl": str(temp_dir / "youtube-audio.%(ext)s"),
                "noplaylist": True, "quiet": True, "no_warnings": True,
                "socket_timeout": 15, "retries": 2, "fragment_retries": 2,
                "progress_hooks": [track_audio_download],
                "max_filesize": 1024 * 1024 * 1024, "match_filter": reject_unsupported,
                "postprocessors": [{"key": "FFmpegExtractAudio", "preferredcodec": "mp3", "preferredquality": "64"}],
            }
            with YoutubeDL(audio_options) as downloader:
                downloader.extract_info(video_url, download=True)
            audio_files = sorted(temp_dir.glob("youtube-audio*.mp3"))
            if not audio_files:
                raise RuntimeError("yt-dlp could not create an audio file. The video may be unavailable or its audio may not be downloadable.")
            set_job(job_id, stage="Transcribing audio on this PC (CPU mode)", progressPercent=22)
            transcript_text = transcribe(audio_files[0], job_id, progress_start=22, progress_end=95)
            source = "yt-dlp audio + FFmpeg + local Whisper"

        if len(transcript_text) < 80:
            raise RuntimeError("No usable YouTube subtitles or speech transcript could be extracted.")
        save_cached_transcript(video_id, transcript_text)
        result_path.write_text("## YouTube transcript\n" + transcript_text, encoding="utf-8")
        set_job(job_id, status="completed", stage="Transcript ready for AI Notes", progressPercent=100,
                transcriptCharacters=len(transcript_text), source=source, resultPath=str(result_path))
    except Exception as exc:
        set_job(job_id, status="failed", stage="YouTube extraction failed", error=str(exc)[:1200])
    finally:
        shutil.rmtree(temp_dir, ignore_errors=True)



@app.get("/health")
def health():
    return {"ok": True, "worker": "local", "modelLoaded": model is not None}


@app.post("/jobs")
async def create_job(file: UploadFile = File(...), kind: str = "video"):
    if kind not in {"audio", "video"}:
        raise HTTPException(400, "Kind must be audio or video.")
    suffix = Path(file.filename or "upload.bin").suffix[:12] or ".bin"
    job_id = str(uuid.uuid4())
    file_path = UPLOAD_DIR / f"{job_id}{suffix}"
    size = 0
    limit = MAX_AUDIO_BYTES if kind == "audio" else MAX_VIDEO_BYTES
    try:
        with file_path.open("wb") as target:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                size += len(chunk)
                if size > limit:
                    raise HTTPException(413, "Audio limit is 30 MB." if kind == "audio" else "Video limit is 2 GB.")
                target.write(chunk)
    except Exception:
        file_path.unlink(missing_ok=True)
        raise
    finally:
        await file.close()

    result_path = UPLOAD_DIR / f"{job_id}.md"
    with jobs_lock:
        jobs[job_id] = {"jobId": job_id, "status": "queued", "stage": "Queued",
                        "progressPercent": 0, "framesProcessed": 0, "totalFrames": 0}
    threading.Thread(target=process, args=(job_id, file_path, kind, result_path), daemon=True).start()
    return {"jobId": job_id, "status": "queued"}


@app.post("/youtube-jobs")
def create_youtube_job(payload: dict):
    video_url = str(payload.get("url", "")).strip()
    if not validate_youtube_url(video_url):
        raise HTTPException(400, "Enter a valid public YouTube video URL. Playlists and other websites are not supported.")
    job_id = str(uuid.uuid4())
    result_path = UPLOAD_DIR / f"{job_id}.md"
    with jobs_lock:
        jobs[job_id] = {"jobId": job_id, "status": "queued", "stage": "Queued",
                        "progressPercent": 0, "framesProcessed": 0, "totalFrames": 0}
    threading.Thread(target=process_youtube, args=(job_id, video_url, result_path), daemon=True).start()
    return {"jobId": job_id, "status": "queued"}


@app.get("/jobs/{job_id}")
def job_status(job_id: str):
    with jobs_lock:
        job = jobs.get(job_id)
        if not job:
            raise HTTPException(404, "Local processing job not found. Keep the worker running.")
        return {key: value for key, value in job.items() if key != "resultPath"}


@app.get("/jobs/{job_id}/result", response_class=PlainTextResponse)
def job_result(job_id: str):
    with jobs_lock:
        job = jobs.get(job_id)
        if not job or job.get("status") != "completed":
            raise HTTPException(409, "The local media job is not complete.")
        path = Path(job["resultPath"])
    if not path.is_file():
        raise HTTPException(404, "Local result file is no longer available.")
    return path.read_text(encoding="utf-8")


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=8765, log_level="info")
