# Long media processing (Google Cloud Run)

The regular Vercel endpoints remain for short audio and six-frame previews. Long media uses an asynchronous Google Cloud pipeline so media bytes never pass through a Vercel request.

## Behavior
- Audio uploads: maximum 30 MB, direct signed upload to private Google Cloud Storage.
- Video uploads: maximum 2 GB; media longer than five hours is rejected.
- Audio: FFmpeg splits into ten-minute MP3 segments; each is transcribed with Groq Whisper and OpenAI Whisper fallback.
- Video: FFmpeg samples exactly one frame per second; Tesseract OCR runs on every sampled frame and stores timestamped text. Five hours yields at most 18,000 sampled frames, not every original FPS frame.
- Pub/Sub dispatches a long-running Cloud Run Job. Firestore stores progress; results are written to GCS and returned through a short-lived signed URL.
- YouTube: this worker does not download media from YouTube URLs. Official YouTube APIs do not provide a general media-download endpoint. Upload media you own or are authorized to process; do not bypass private-video access, DRM, or platform restrictions.

## Required GCP resources
Enable Cloud Run, Cloud Build, Cloud Storage, Firestore (Native mode), and Pub/Sub APIs. Create a private GCS bucket with public access prevention, a Firestore database, and a Pub/Sub topic named `notemap-media-jobs`.

Deploy:
1. Cloud Run Job `notemap-media-worker` using `media-worker/Dockerfile`, task timeout 24 hours, one task, one retry. The dispatcher supplies JOB_ID, SOURCE_BUCKET, SOURCE_OBJECT and MEDIA_LANGUAGE for each execution.
2. Cloud Run service `notemap-media-dispatcher` using the same image and default Docker command (FastAPI). Configure GCP_PROJECT_ID, GCP_RUN_REGION and GCP_MEDIA_WORKER_JOB=notemap-media-worker.
3. Pub/Sub push subscription targeting `https://YOUR-DISPATCHER-URL/tasks/process` with OIDC authentication. Grant the OIDC identity Cloud Run Invoker on the dispatcher.

## IAM
Use separate service accounts:
- Vercel API: sign GCS upload/read URLs, read uploaded-object metadata, create/update Firestore job documents, publish Pub/Sub messages. Grant narrowly scoped bucket object access, Firestore access and Pub/Sub Publisher.
- Dispatcher: execute the named Cloud Run Job and act as the Job execution service account.
- Job execution identity: read/write objects in the media bucket, read/write Firestore, and write logs.
- Pub/Sub push identity: Cloud Run Invoker on the dispatcher.

Create a service-account key for the Vercel API identity and store its full JSON in a server-side Vercel environment variable. Never use a VITE_ prefix or commit the key. Store Groq/OpenAI keys in Secret Manager for the Cloud Run Job.

## Vercel environment
Set:
- GCP_PROJECT_ID
- GCP_SERVICE_ACCOUNT_JSON (valid service-account JSON)
- GCS_MEDIA_BUCKET
- GCP_MEDIA_JOBS_TOPIC=notemap-media-jobs

Cloud Run dispatcher:
- GCP_PROJECT_ID
- GCP_RUN_REGION
- GCP_MEDIA_WORKER_JOB=notemap-media-worker

Cloud Run Job:
- GROQ_API_KEY and/or OPENAI_API_KEY
- Optional GROQ_TRANSCRIPTION_MODEL (default whisper-large-v3-turbo)
- Optional OPENAI_TRANSCRIPTION_MODEL (default whisper-1)

## Example deployment
```bash
gcloud builds submit --tag REGION-docker.pkg.dev/PROJECT_ID/notemap/media-worker:latest ./media-worker

gcloud run jobs deploy notemap-media-worker \
  --image REGION-docker.pkg.dev/PROJECT_ID/notemap/media-worker:latest \
  --region REGION --task-timeout 24h --max-retries 1 --tasks 1 \
  --service-account MEDIA_JOB_SERVICE_ACCOUNT --command python --args main.py \
  --set-env-vars GCP_PROJECT_ID=PROJECT_ID,GCS_MEDIA_BUCKET=BUCKET_NAME

gcloud run deploy notemap-media-dispatcher \
  --image REGION-docker.pkg.dev/PROJECT_ID/notemap/media-worker:latest \
  --region REGION --no-allow-unauthenticated \
  --service-account MEDIA_DISPATCHER_SERVICE_ACCOUNT \
  --set-env-vars GCP_PROJECT_ID=PROJECT_ID,GCP_RUN_REGION=REGION,GCP_MEDIA_WORKER_JOB=notemap-media-worker
```

Configure bucket CORS to allow the NoteMap production origin to send PUT requests with Content-Type to signed upload URLs. Keep the bucket private and use short-lived signed URLs.

## Frontend flow
POST /api/media-jobs with action=create returns a signed upload URL; the browser uploads directly to GCS; action=submit validates the object and publishes a job; action=status returns progress and a signed result URL.

## Operational notes
- This integration is not active until GCP resources, IAM, Vercel environment variables and the Pub/Sub push subscription are provisioned.
- OCR quality depends on frame clarity and resolution. Five hours at one frame per second means up to 18,000 OCR operations; processing time and Cloud Run/GCS/Firestore/AI charges depend on media complexity and provider quotas.
- The UI polls while the page remains open. Cloud Run processing continues if the page closes, but automatic job restoration after browser reload is not implemented yet.
- Configure GCS lifecycle deletion and Firestore TTL for uploaded media/results according to your retention requirements.
