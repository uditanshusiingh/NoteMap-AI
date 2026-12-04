# Zero-cost local media processing

NoteMap's long-media path now runs on the user's own Windows PC. It does not use Cloudflare R2, Railway, Google Cloud, MongoDB, a paid transcription API, or Vercel serverless compute for media processing.

## What it does

- Audio upload: up to 30 MB.
- Video upload: up to 2 GB and 5 hours maximum.
- Audio transcription: local faster-whisper model (small by default), CPU + INT8, no API key.
- Audio is split into ten-minute MP3 segments by FFmpeg.
- Video: FFmpeg samples one frame every second; Tesseract OCR runs on every sampled frame, with English and Hindi language packs.
- A five-hour video produces up to 18,000 OCR frames.
- Extracted audio transcript and timestamped OCR are merged into the NoteMap transcript field.

## Requirements (Windows)

1. Python 3.12.
2. FFmpeg available on PATH.
3. Tesseract OCR available on PATH, with English and Hindi language data.
4. Node.js 20+ (yt-dlp JavaScript challenge support; Deno is also supported).
5. Internet for yt-dlp YouTube access, initial Python packages and Whisper model download. Whisper processing runs locally.
6. Enough free disk space for the source media, temporary frames and Whisper model. A five-hour video can create a large number of temporary JPEGs.

Install FFmpeg and Tesseract if missing:

~~~powershell
winget install Gyan.FFmpeg
winget install UB-Mannheim.TesseractOCR
~~~

Close and reopen the terminal after installing so PATH updates apply. Confirm with ffmpeg -version and tesseract --list-langs (must include eng and hin).

## Setup

1. Download or clone the NoteMap AI repository.
2. Open local-media-worker in File Explorer.
3. Double-click setup-windows.bat. It creates a Python virtual environment and installs the worker packages.
4. Double-click start-windows.bat. Keep its terminal window open while processing.
5. Open https://notemap-ai.vercel.app. Paste a YouTube link and choose Generate Notes. If hosted captions are unavailable, NoteMap automatically tries yt-dlp subtitles, then permitted audio extraction + local Whisper.
6. Long audio and Full video OCR uploads remain available as optional tools.
7. If the browser asks permission to access the local network, allow it for NoteMap AI.
8. The first run downloads the Whisper small model (several hundred MB). Later runs reuse the cached model.

The local worker listens only on 127.0.0.1:8765. Browser requests are restricted to the production NoteMap origin and local Vite development origins. Uploaded source files are deleted after processing; the Markdown result remains in %USERPROFILE%\.notemap-ai\media for the lifetime of that worker process.

## Resource expectations and limits

- This uses the user's CPU, RAM, disk and electricity. It is free of service charges, but not resource-free.
- A 5-hour video at 1 FPS means up to 18,000 Tesseract OCR calls. On a typical laptop, processing may take many hours.
- The default Whisper model is small, CPU INT8. Set NOTEMAP_WHISPER_MODEL=base for a smaller/faster model with lower transcription accuracy, or medium if the PC has enough RAM and patience.
- Keep the worker running and the PC awake. Jobs and status are held in worker memory; closing the worker terminates active jobs.
- The worker processes one job at a time by design.
- Local worker jobs are not a public cloud queue and are not shared between devices.
- A browser refresh loses the current UI polling state, but does not stop the worker thread. The job id is not yet restored automatically after refresh.

## Troubleshooting

- Local worker is not ready: run start-windows.bat and keep its window open.
- ffmpeg not found: install FFmpeg and restart the terminal.
- tesseract not found or missing languages: install Tesseract and ensure eng and hin are listed by tesseract --list-langs.
- Browser local-network error: allow local network access for the NoteMap site, then retry. Use a current Chrome or Edge browser.
- Out of memory: change NOTEMAP_WHISPER_MODEL to base and close other applications. The full 5-hour OCR task still needs substantial disk space.
- If a job fails, read the worker terminal output and the error shown in NoteMap.

## Automatic YouTube fallback

1. NoteMap first tries its existing hosted caption extractors.
2. If those fail, the browser automatically asks the local worker to try yt-dlp subtitles, including available English/Hindi automatic captions.
3. If no usable subtitle is available, yt-dlp attempts to retrieve an accessible audio stream and FFmpeg extracts MP3 audio.
4. The existing local faster-whisper model transcribes the audio in ten-minute chunks.
5. NoteMap sends that transcript to the existing AI Notes API automatically. The user does not need to download or upload an audio file manually.

The local worker accepts only HTTPS YouTube watch, shorts, embed, live and youtu.be video URLs; it rejects playlists and other hosts. It does not use cookies, bypass DRM, access private videos, defeat paywalls, or circumvent platform restrictions. Extraction can still fail when YouTube does not permit access from the current network, the video is unavailable, or no downloadable audio/subtitle track is exposed.
