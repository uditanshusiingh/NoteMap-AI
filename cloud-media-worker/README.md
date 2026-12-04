# NoteMap AI cloud media worker

This is a long-running Railway worker. It polls the MongoDB-backed \`MediaJob\` queue and processes public YouTube transcription jobs outside Vercel Functions and users' laptops.

## What it does

1. Claims one queued job atomically using MongoDB, so two replicas cannot own the same active job.
2. Checks the shared seven-day public-transcript cache.
3. Tries YouTube subtitle tracks first (English/Hindi).
4. If captions are unavailable, extracts an accessible audio stream and transcribes it with faster-whisper on cloud CPU.
5. Writes progress, transcript, and terminal status to the job document. The API only returns a job to its authenticated owner.
6. Retries interrupted/failed jobs up to three attempts. User active-job slots are released once on completion/final failure.

The worker processes one job at a time per replica. Add Railway replicas to increase throughput; each replica claims jobs independently. Free users can have one active media job; active Pro users can have two. API creation is also rate-limited by IP and account. Daily Free transcription quota is enforced by the API.

## Railway deployment

Create a new Railway service from this repository and set its **Dockerfile path** to \`cloud-media-worker/Dockerfile\` (or set the service root directory to \`cloud-media-worker\` and use \`Dockerfile\`).

Required environment variables:
- \`MONGODB_URI\` — same Atlas cluster used by NoteMap AI, with read/write access to the app database.
- \`MONGODB_DB_NAME\` — optional; omit when the URI already includes the database name.

Optional:
- \`NOTEMAP_WHISPER_MODEL=base\` — CPU-friendly default; \`small\` improves accuracy but needs more compute.
- \`NOTEMAP_MEDIA_POLL_SECONDS=3\`
- \`NOTEMAP_MEDIA_LOCK_MINUTES=60\` — stale-job lease; minimum 30 minutes.

Deploy as a **worker service**, not a public web service. No public port or worker API secret is required. Restrict the MongoDB database user to the NoteMap database and configure Atlas network access for Railway's egress addresses where practical. Never commit the MongoDB URI.

## Operational notes

- Vercel handles AI note generation through the existing \`/api/generate\` endpoint; this worker handles only the long-running YouTube extraction/transcription fallback.
- The browser polls \`/api/media-jobs\`; every read is scoped by the verified session's user ID.
- Job documents expire after seven days. Public transcript cache entries expire after seven days.
- Caption extraction is preferred. Audio fallback works only when YouTube exposes an accessible stream; the worker does not use cookies, access private videos, bypass DRM, or defeat access restrictions.
- CPU Whisper fallback consumes cloud CPU and may incur Railway usage charges. Start with one replica and monitor resource usage.
- Uploaded audio/video OCR still uses the existing local worker in this rollout; this cloud queue covers the automatic YouTube fallback.
- A fresh Railway deployment and environment setup are required before the cloud fallback can process jobs. Until then, the API fails closed with a clear unavailable status; it never routes work to the visitor's computer.
