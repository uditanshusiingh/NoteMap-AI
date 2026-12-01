# NoteMap AI long-media worker

This Cloud Run worker processes media uploaded by the user to a private Google Cloud Storage bucket. It is designed for media up to five hours and extracts one frame per second (up to 18,000 frames).

## Pipeline
1. Download the uploaded object from GCS to ephemeral worker storage.
2. Validate duration with ffprobe; reject media longer than five hours.
3. Extract audio and split it into ten-minute MP3 segments.
4. Transcribe each segment with Groq Whisper, falling back to OpenAI Whisper.
5. For video, use FFmpeg `fps=1` and Tesseract OCR on every extracted frame. Each text result is tagged with its second offset.
6. Write combined transcript/OCR Markdown to GCS and update Firestore job progress.

## Deploy
See `../docs/LONG_MEDIA_WORKER.md` for GCP resources, environment variables, IAM, and Vercel integration.

The worker does not download media from YouTube URLs. YouTube's official APIs do not provide a general media-download endpoint. Users must upload media they own or are authorized to process. Do not use this worker to bypass private-video access, DRM, or platform restrictions.
