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

1. Python 3.10–3.12.
2. FFmpeg available on PATH.
3. Tesseract OCR available on PATH, with English and Hindi language data.
4. Internet only for the initial Python packages and Whisper model download. Processing then runs locally.
5. Enough free disk space for the source media, temporary frames and Whisper model. A five-hour video can create a large number of temporary JPEGs.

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
5. Open https://notemap-ai.vercel.app and choose Long audio or Full video OCR.
6. If the browser asks permission to access the local network, allow it for NoteMap AI.
7. The first run downloads the Whisper small model (several hundred MB). Later runs reuse the cached model.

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

## YouTube

The local worker accepts media files that the user can lawfully access. It does not download audio/video from YouTube URLs or bypass DRM, private-video access, or platform restrictions. Existing YouTube captions/transcript extraction remains the zero-cost first option. If captions are unavailable, use a locally saved/exported file only when you have authorization to do so, then upload it to the local worker.
