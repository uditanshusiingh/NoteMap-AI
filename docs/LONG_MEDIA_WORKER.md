# Long media processing (Railway + Cloudflare R2)

Long audio/video processing runs in a persistent Railway worker. Vercel only creates jobs, signs short-lived object-storage URLs, and returns job status. Media bytes are uploaded directly from the browser to a private Cloudflare R2 bucket; the worker reads and writes objects through the S3-compatible API.

## Processing behavior

- Audio upload limit: 30 MB.
- Video upload limit: 2 GB and 5 hours maximum.
- Audio: FFmpeg splits audio into ten-minute MP3 segments; each segment is transcribed with Groq Whisper and OpenAI Whisper fallback.
- Video: FFmpeg samples one frame per second; Tesseract OCR runs on every sampled frame and stores timestamped text. A five-hour video produces at most 18,000 sampled frames, not every original FPS frame.
- MongoDB stores the queue and job progress. The worker atomically claims queued jobs, renews a processing lease, and retries a failed job once.
- Results are stored in R2 and returned through a one-hour presigned download URL.
- YouTube: this worker processes uploaded media files. It does not download media from YouTube URLs. Existing YouTube caption extraction remains available. For videos you own or are authorized to process, use an authorized export/download and upload the file. Do not bypass private-video access, DRM, or platform restrictions.

## Architecture

1. Browser calls `POST /api/media-jobs` with `action=create`.
2. Vercel validates type/size, creates a MongoDB job and returns a short-lived R2 presigned PUT URL.
3. Browser uploads directly to R2; media bytes do not pass through Vercel.
4. Browser calls `action=submit`; Vercel verifies the uploaded object's size/type and changes the job status to `queued`.
5. A persistent Railway worker polls the same MongoDB collection, atomically claims a job, downloads the object from R2, transcribes audio, OCRs video frames, and uploads Markdown results.
6. Browser polls `action=status`; completed jobs receive a one-hour R2 presigned GET URL.

## Required accounts and resources

- A MongoDB deployment reachable from Vercel and Railway. NoteMap already uses `MONGODB_URI`; the worker shares this database.
- A Cloudflare account with one private R2 bucket and an R2 API token scoped to that bucket with Object Read & Write permissions.
- A Railway project connected to this GitHub repository. Create one persistent worker service from the `media-worker` directory. Do not configure it as a cron job or serverless function.

## Cloudflare R2 setup

1. Create a private bucket, for example `notemap-media`.
2. Create an R2 API token scoped to this bucket with Object Read & Write permissions.
3. Copy the Account ID, Access Key ID and Secret Access Key into the server-side environment variables below. Never put these in frontend variables or commit them.
4. Configure bucket CORS:
   - Allowed origin: `https://notemap-ai.vercel.app`
   - Allowed methods: `PUT`, `HEAD`, `GET`
   - Allowed headers: `Content-Type`
   - Expose headers: `ETag`
   - Max age: `3600`
5. Keep the bucket private. The application uses short-lived presigned URLs; do not enable public bucket access.

R2 supports the S3 API and presigned PUT/GET/HEAD URLs. Standard R2 storage has no Internet egress charge; storage and request operations are billed according to Cloudflare's current pricing.

## Railway worker setup

1. Create a Railway project and connect the `uditanshusiingh/NoteMap-AI` GitHub repository.
2. Add a service for the repository. Set its **Root Directory** to `/media-worker`; Railway will build `media-worker/Dockerfile`.
3. Use a persistent service with one replica. The process runs continuously and polls MongoDB. Do not enable scale-to-zero for this worker.
4. Allocate sufficient resources for FFmpeg and up to 18,000 OCR frames. Start with 4 vCPU and 8 GB RAM if the plan/account permits; monitor memory, disk and processing time before increasing concurrency.
5. Add the worker environment variables listed below and deploy.
6. Confirm logs show: `NoteMap Railway media worker started; polling MongoDB queue.`

The worker uses temporary local disk for the source media and extracted frames. Ensure the service has enough ephemeral disk for a 2 GB source plus extracted JPEGs. Keep one replica initially so jobs are processed sequentially and resource use is predictable.

## Environment variables

### Vercel Production (API)

Set these as server-side variables (no `VITE_` prefix):

- `MONGODB_URI` — existing NoteMap MongoDB connection string.
- `MONGODB_DB_NAME` — optional; set only if the MongoDB URI does not include the intended database name.
- `R2_ACCOUNT_ID`
- `R2_ACCESS_KEY_ID`
- `R2_SECRET_ACCESS_KEY`
- `R2_BUCKET_NAME`
- Existing `GROQ_API_KEY` / `OPENAI_API_KEY` are not required by the Vercel API for media processing.

### Railway worker

- `MONGODB_URI` — same database connection string used by Vercel.
- `MONGODB_DB_NAME` — optional; use the same database as Vercel.
- `R2_ACCOUNT_ID`
- `R2_ACCESS_KEY_ID`
- `R2_SECRET_ACCESS_KEY`
- `GROQ_API_KEY` and/or `OPENAI_API_KEY`
- Optional `GROQ_TRANSCRIPTION_MODEL` (default `whisper-large-v3-turbo`)
- Optional `OPENAI_TRANSCRIPTION_MODEL` (default `whisper-1`)

Use Railway's secret variables for provider keys and storage credentials. Do not commit credentials or paste them into chat.

## Limits, reliability and cost

- Five hours at one frame per second means up to 18,000 OCR operations. Actual runtime depends on video resolution, CPU allocation, disk speed and OCR complexity.
- Audio transcription uses external provider APIs and is subject to their request limits, quotas and pricing.
- R2 storage and request costs apply; R2 currently does not charge Internet egress for standard storage.
- Railway compute is usage-billed and a worker processing continuously will incur compute costs. Review Railway's current plan/resource limits before enabling production uploads.
- MongoDB is both the queue and job store. The worker claims jobs atomically and uses a lease so interrupted jobs can be retried after the lease expires.
- The UI polls while the page remains open. Processing continues if the page closes, but automatic restoration of an in-progress job after browser reload is not implemented yet.
- Add a retention policy for old R2 uploads/results and MongoDB media job records. The media job schema currently expires job documents after 14 days; configure an R2 lifecycle rule separately to delete old objects.

## Production rollout checklist

- [ ] Create private R2 bucket and scoped token.
- [ ] Configure R2 CORS for the production origin.
- [ ] Configure Vercel Production variables.
- [ ] Create Railway worker service rooted at `/media-worker`.
- [ ] Configure Railway worker variables and deploy one persistent replica.
- [ ] Verify Railway worker logs and Vercel deployment.
- [ ] Upload a short audio file and a short video; verify transcript, OCR, status updates and result download.
- [ ] Test a 30-minute video, then a 1-hour video while monitoring resource usage.
- [ ] Only after those pass, test a five-hour video and verify all expected one-second frame samples were processed.

## Local worker syntax check

```bash
python -m py_compile media-worker/main.py
```
