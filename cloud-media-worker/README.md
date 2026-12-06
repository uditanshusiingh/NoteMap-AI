# NoteMap AI cloud media worker

This worker supports two execution modes:

- **GitHub Actions one-shot mode:** processes one specific MongoDB media job passed with `python worker.py --job-id <uuid>`, then exits. The workflow is in `.github/workflows/youtube-transcription.yml`.
- **Railway polling mode:** starts the existing long-running queue poller with `python worker.py`. Keep this online as a fallback during the GitHub Actions rollout.

## Processing flow

1. Claim a queued job atomically from MongoDB. In one-shot mode, the claim is restricted to the requested job UUID.
2. Check the shared seven-day YouTube public-transcript cache (other platforms are not cached).
3. Try caption/subtitle tracks first using yt-dlp extractors for supported public platforms, including YouTube, Vimeo and Instagram when the media is publicly accessible.
4. If captions are unavailable, extract an accessible audio stream and transcribe it with faster-whisper on CPU.
5. Write progress, transcript, and terminal status to the job document. The API returns a job only to its authenticated owner.
6. Retry transient failures up to three attempts and release the user's active-job slot once on completion or terminal failure.

MongoDB atomic claims prevent a Railway replica and a GitHub Actions run from owning the same job simultaneously.

## GitHub Actions setup

Follow **[GitHub Actions Media Worker Setup](../docs/GITHUB_ACTIONS_MEDIA_WORKER.md)**. In short:

- GitHub Actions repository secret: `MONGODB_URI`.
- Optional GitHub Actions repository secret: `YOUTUBE_COOKIES_BASE64` (base64-encoded Netscape-format `cookies.txt`) to help yt-dlp when YouTube challenges the worker IP. The worker writes it to a permission-restricted temporary file and deletes it when the job exits.
- Optional GitHub Actions repository secret: `MONGODB_DB_NAME`.
- Vercel Production environment variable: `NOTEMAP_GITHUB_ACTIONS_TOKEN`, a fine-grained token restricted to this repository with Actions read/write permission.
- Optional Vercel variables: `NOTEMAP_GITHUB_REPOSITORY`, `NOTEMAP_GITHUB_WORKFLOW`, and `NOTEMAP_GITHUB_REF`.

Never commit MongoDB connection strings or GitHub tokens.

## Railway fallback

The long-running Railway service can continue using the same Dockerfile and environment variables:

- `MONGODB_URI`
- `MONGODB_DB_NAME` (optional)
- `YOUTUBE_COOKIES_BASE64` (optional; same base64-encoded Netscape cookie export)
- `NOTEMAP_WHISPER_MODEL=base`
- `NOTEMAP_MEDIA_POLL_SECONDS=3`
- `NOTEMAP_MEDIA_LOCK_MINUTES=60`

Do not stop Railway until GitHub Actions has completed repeated real transcription tests, including a no-caption video that exercises the Whisper fallback.

## Operational notes

- The worker processes one job at a time per execution.
- Free users can have one active media job; active Pro users can have two. API creation is rate-limited and daily Free transcription quota is enforced by the API.
- Job documents and shared public transcript cache entries expire after seven days.
- CPU Whisper fallback can be slow, especially on long videos. Captions are preferred.
- YouTube cookies are optional and are used only when explicitly configured as a deployment secret. They may expire or be revoked; rotate the secret when extraction starts failing again. Never commit cookies, paste them into chat, or expose them to the browser. Cookies do not bypass DRM or grant access to content the account is not authorized to view. Instagram/Vimeo and other yt-dlp-supported links work only when their captions or media streams are accessible under the platform's rules. Private posts, geo/age restrictions, DRM, signed-link expiry, and platform changes may prevent extraction.
- Uploaded audio/video OCR continues to use the existing local media workflow; this cloud queue covers automatic YouTube extraction/transcription only.
