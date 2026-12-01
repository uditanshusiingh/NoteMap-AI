import base64
import json
import os
import subprocess
import tempfile
import time
from pathlib import Path

import requests
from fastapi import FastAPI, HTTPException, Request
from google.cloud import firestore, storage

app = FastAPI(title="NoteMap Media Worker")
storage_client = storage.Client()
db = firestore.Client()
MAX_DURATION_SECONDS = 5 * 60 * 60
FRAME_INTERVAL_SECONDS = 1
AUDIO_CHUNK_SECONDS = 600
MAX_TRANSCRIPTION_BYTES = 20 * 1024 * 1024


def update_job(job_id: str, **fields):
    fields["updatedAt"] = firestore.SERVER_TIMESTAMP
    db.collection("mediaJobs").document(job_id).set(fields, merge=True)


def run(command):
    result = subprocess.run(command, capture_output=True, text=True)
    if result.returncode:
        raise RuntimeError((result.stderr or "Media processing command failed")[-3000:])
    return result.stdout.strip()


def probe_duration(path: str) -> float:
    value = run([
        "ffprobe", "-v", "error", "-show_entries", "format=duration",
        "-of", "default=noprint_wrappers=1:nokey=1", path
    ])
    duration = float(value)
    if duration <= 0 or duration > MAX_DURATION_SECONDS:
        raise ValueError("Media duration must be between 1 second and 5 hours.")
    return duration


def transcribe_audio(path: str, language: str = "") -> str:
    providers = [
        ("Groq", os.getenv("GROQ_API_KEY"), "https://api.groq.com/openai/v1/audio/transcriptions",
         os.getenv("GROQ_TRANSCRIPTION_MODEL", "whisper-large-v3-turbo")),
        ("OpenAI", os.getenv("OPENAI_API_KEY"), "https://api.openai.com/v1/audio/transcriptions",
         os.getenv("OPENAI_TRANSCRIPTION_MODEL", "whisper-1")),
    ]
    providers = [p for p in providers if p[1]]
    if not providers:
        raise RuntimeError("Configure GROQ_API_KEY or OPENAI_API_KEY on the worker.")

    transcripts = []
    with tempfile.TemporaryDirectory() as temp:
        pattern = str(Path(temp) / "audio-%03d.mp3")
        run(["ffmpeg", "-y", "-i", path, "-vn", "-ac", "1", "-ar", "16000",
             "-b:a", "64k", "-f", "segment", "-segment_time", str(AUDIO_CHUNK_SECONDS),
             "-reset_timestamps", "1", pattern])
        chunks = sorted(Path(temp).glob("audio-*.mp3"))
        for index, chunk in enumerate(chunks):
            if chunk.stat().st_size > MAX_TRANSCRIPTION_BYTES:
                raise RuntimeError("An audio segment exceeded the transcription provider's safe upload size.")
            errors = []
            for name, key, endpoint, model in providers:
                try:
                    with chunk.open("rb") as audio_file:
                        response = requests.post(
                            endpoint,
                            headers={"Authorization": f"Bearer {key}"},
                            files={"file": (chunk.name, audio_file, "audio/mpeg")},
                            data={"model": model, **({"language": language} if language else {})},
                            timeout=180,
                        )
                    response.raise_for_status()
                    text = str(response.json().get("text", "")).strip()
                    if text:
                        transcripts.append(f"[Audio segment {index + 1}]\n{text}")
                        break
                    errors.append(f"{name} returned empty text")
                except Exception as exc:
                    errors.append(f"{name}: {exc}")
            else:
                raise RuntimeError("Audio transcription failed: " + " | ".join(errors))
    return "\n\n".join(transcripts)


def extract_and_ocr_frames(path: str, duration: float, job_id: str) -> str:
    lines = []
    with tempfile.TemporaryDirectory() as temp:
        pattern = str(Path(temp) / "frame-%06d.jpg")
        run([
            "ffmpeg", "-hide_banner", "-loglevel", "error", "-i", path,
            "-vf", "fps=1,scale='min(1280,iw)':-2", "-q:v", "5",
            "-vsync", "0", pattern
        ])
        frames = sorted(Path(temp).glob("frame-*.jpg"))
        expected = min(int(duration) + 1, MAX_DURATION_SECONDS)
        if len(frames) > expected + 2:
            raise RuntimeError("Frame extraction returned an unexpected frame count.")
        total = len(frames)
        for index, frame in enumerate(frames):
            timestamp = index
            try:
                text = run(["tesseract", str(frame), "stdout", "-l", "eng+hin", "--psm", "6"])
            except Exception as exc:
                text = f"[OCR failed for this frame: {exc}]"
            if text.strip():
                lines.append(f"[{timestamp // 3600:02d}:{(timestamp % 3600) // 60:02d}:{timestamp % 60:02d}]\n{text.strip()}")
            if index % 30 == 0 or index + 1 == total:
                update_job(job_id, framesProcessed=index + 1, totalFrames=total,
                           progressPercent=round((index + 1) / max(total, 1) * 100, 1),
                           stage="frame-ocr")
    return "\n\n".join(lines)


def process_job(payload: dict):
    job_id = str(payload["jobId"])
    bucket_name = str(payload["bucket"])
    object_name = str(payload["object"])
    language = str(payload.get("language", ""))[:12]
    update_job(job_id, status="processing", stage="download", progressPercent=0, attempts=firestore.Increment(1))

    bucket = storage_client.bucket(bucket_name)
    source = bucket.blob(object_name)
    if not source.exists():
        raise RuntimeError("Uploaded media object was not found.")
    content_type = source.content_type or ""
    with tempfile.TemporaryDirectory() as temp:
        suffix = ".audio" if content_type.startswith("audio/") else ".video"
        local_path = str(Path(temp) / ("source" + suffix))
        source.download_to_filename(local_path)
        duration = probe_duration(local_path)
        update_job(job_id, durationSeconds=duration, stage="audio-transcription", progressPercent=2)

        audio_text = transcribe_audio(local_path, language)
        update_job(job_id, stage="frame-ocr", progressPercent=10, audioCharacters=len(audio_text))

        visual_text = ""
        if content_type.startswith("video/") or suffix == ".video":
            visual_text = extract_and_ocr_frames(local_path, duration, job_id)

        combined = "\n\n".join(part for part in [
            "## Audio transcript\n" + audio_text if audio_text else "",
            "## Frame-by-frame OCR (one frame per second)\n" + visual_text if visual_text else "",
        ] if part)
        output_name = f"media-results/{job_id}.md"
        output_blob = bucket.blob(output_name)
        output_blob.upload_from_string(combined, content_type="text/markdown; charset=utf-8")
        update_job(job_id, status="completed", stage="completed", progressPercent=100,
                   outputObject=output_name, transcriptCharacters=len(audio_text),
                   ocrCharacters=len(visual_text), completedAt=firestore.SERVER_TIMESTAMP)


@app.get("/health")
def health():
    return {"ok": True, "service": "notemap-media-worker"}


@app.post("/tasks/process")
async def process_task(request: Request):
    envelope = await request.json()
    message = envelope.get("message", {})
    encoded = message.get("data")
    if not encoded:
        raise HTTPException(status_code=400, detail="Missing Pub/Sub message data.")
    try:
        payload = json.loads(base64.b64decode(encoded).decode("utf-8"))
        process_job(payload)
        return {"ok": True}
    except Exception as exc:
        job_id = str(payload.get("jobId", "")) if "payload" in locals() else ""
        if job_id:
            update_job(job_id, status="failed", stage="failed", error=str(exc)[:1200])
        raise HTTPException(status_code=500, detail=str(exc))
