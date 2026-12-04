# NoteMap AI cloud media worker rollout

The application now has a MongoDB-backed queue for authenticated YouTube transcription fallback jobs. AI note generation itself already runs in the Vercel \`/api/generate\` server-side handler; it does not execute Whisper on the user's laptop.

## Deploy the worker

1. In Railway, create a new service from \`uditanshusiingh/NoteMap-AI\`.
2. Set the Dockerfile path to \`cloud-media-worker/Dockerfile\`.
3. Add \`MONGODB_URI\` using the same MongoDB Atlas database as the Vercel project. Optionally set \`MONGODB_DB_NAME\` if the URI has no database name.
4. Set \`NOTEMAP_WHISPER_MODEL=base\` (optional; captions are attempted first).
5. Deploy one replica initially. The worker is a background process and does not need a public domain or exposed port.
6. Test with an authenticated account using a public YouTube video that has captions, then test a video without captions to exercise the cloud CPU Whisper fallback.
7. Monitor Railway CPU, memory and logs before increasing replicas.

## Vercel configuration

No new Vercel environment variable is required for the queue itself. The API uses the existing \`MONGODB_URI\`, \`AUTH_JWT_SECRET\`, and shared Upstash rate-limit configuration. Ensure these are configured in Production and Preview. MongoDB must allow the Railway worker's outbound network access and the database user must have read/write access to the application database.

## Isolation and limits

- Every job stores its owner \`userId\`; the API never returns another user's job or transcript.
- Free users: one active job and five cloud transcription jobs per UTC day.
- Active Pro users: two active jobs; existing Pro plan policy applies.
- Creation is rate-limited to five requests per account/IP per minute.
- A user slot is reserved atomically and released once on completion or terminal failure.
- Jobs and shared public transcript cache expire after seven days.
- Worker claims use atomic MongoDB updates and a stale lease, allowing another replica to recover an interrupted job.

## Scope

The cloud worker handles the YouTube fallback path only. Existing text/transcript AI note generation remains on Vercel. Audio/video file uploads and frame OCR still use the local media worker and are not migrated in this change. The cloud YouTube worker is not active until the Railway service is deployed and its MongoDB environment is configured.
