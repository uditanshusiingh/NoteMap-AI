# NoteMap AI

AI-powered study notes from YouTube lectures or pasted transcripts.

## Stack

- React 19 + Vite 7
- Bootstrap 5 + custom CSS
- Vercel serverless API functions
- Multi-provider AI routing with automatic provider/model fallback (Groq, Gemini, Cerebras, OpenRouter, DeepSeek, Mistral, Together, SambaNova, Fireworks, OpenAI, Anthropic, and xAI)
- Multi-pass YouTube caption extraction (library + caption-track discovery, original/auto-caption and language fallback)
- Audio-file speech-to-text fallback through Groq Whisper or OpenAI Whisper (requires provider API key)
- Local video frame sampling with Vision AI/OCR through Gemini or OpenAI (requires provider API key)
- Markdown rendering and TXT/PDF export
- MongoDB + Mongoose connection helper and User/Note schemas

## Run locally

1. Install Node.js 20 or newer.
2. Install dependencies:
   `npm install`
3. Copy `.env.example` to `.env.local` and add API keys for the providers you want to enable. At least one provider key is required.
4. Start the Vite frontend:
   `npm run dev`
5. To run the Vercel API routes locally, install the Vercel CLI and run:
   `npx vercel dev`

The Vite development server alone does not execute the `api/` serverless functions.

## Environment variables

- `AI_PROVIDER_ORDER` — optional provider priority list; providers without keys are skipped.
- `AI_PROVIDER_TIMEOUT_MS` — optional per-provider request timeout (default 20,000 ms).
- Provider keys: `GROQ_API_KEY`, `GEMINI_API_KEY`, `CEREBRAS_API_KEY`, `OPENROUTER_API_KEY`, `DEEPSEEK_API_KEY`, `MISTRAL_API_KEY`, `TOGETHER_API_KEY`, `SAMBANOVA_API_KEY`, `FIREWORKS_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, and `XAI_API_KEY`. Configure only providers for which you have valid credentials.
- Optional model overrides: `GROQ_MODELS`, `GEMINI_MODELS`, etc. Use comma-separated model IDs in priority order. Keep every key server-side; never use a `VITE_` prefix.
- `MONGODB_URI` — required by `/api/health` for the MongoDB ping check.
- `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` — recommended shared sliding-window rate limiting for public AI endpoints. Without these, only an instance-local best-effort limit is applied; it is not reliable across Vercel serverless instances.

Never commit `.env.local` or any file containing real API keys.

## Current implementation

Implemented:
- Responsive dashboard and note-generation interface
- YouTube URL validation and optional pasted transcript
- YouTube caption retrieval with automatic fallback across available tracks/languages
- Optional audio upload transcription, local video frame analysis/OCR, PDF text extraction, scanned-PDF OCR and PowerPoint slide-text extraction
- Detailed, revision, and interview note styles
- Hindi, English, and Hinglish output selection
- Multi-provider Markdown generation with automatic model/provider fallback and transcript chunking
- Markdown rendering, TXT download, and PDF export
- MongoDB connection helper, health endpoint, and User/Note schemas

Not yet implemented:
- Signup/login and server-side authentication
- Persisting generated notes and collections to MongoDB
- Cross-device note sync
- Server-side authentication, per-user quotas, and durable abuse protection (shared IP rate limiting is available when Upstash is configured)
- Billing, admin controls, and automated tests

Notes, collections, study plans, quiz attempts, and settings are currently stored in browser `localStorage`; there is no cross-device account sync yet. Question Solver self-check feedback feeds topic-level weak-topic analytics.

## Verification workflows\n\n- `npm test` runs unit and API contract tests.\n- `.github/workflows/e2e.yml` runs Playwright browser flows for navigation, Question Solver streaming, self-check persistence, PDF download, API error handling, and mobile overflow.\n- `.github/workflows/security-audit.yml` audits production dependencies. jsPDF is pinned to the patched 4.2.1 line.\n- `.github/workflows/production-check.yml` can be run manually with the deployed base URL; enable live AI tests only when you want real provider calls and accept provider usage.\n- `NOTEMAP_BASE_URL=https://your-deployment.example node scripts/verify-production.mjs` runs the deployment/API smoke checks. Set `RUN_LIVE_AI_TESTS=1` to test actual note, question, and image generation.\n\n## Production checklist

Before making the public generation endpoint broadly available:
- Add authentication and authorize every note read/write by verified user ID.
- Configure the shared Upstash Redis rate limiter for cross-instance IP limits; add verified-user quotas after authentication exists.
- Add usage quotas, cost monitoring, and abuse protection.
- Validate and constrain all request fields on the server.
- Run the CI unit/build suite, Playwright browser suite, and manual live AI verification workflow after each relevant release.
- Configure multiple AI provider keys and monitor provider quotas, latency, and billing.
- Add error monitoring and privacy/retention controls.

## Media extraction fallbacks

- Caption retrieval tries the transcript library first, then discovers available YouTube caption tracks and attempts original/auto-caption tracks with language preference fallback. YouTube may still deny access or expose no captions.
- If captions are unavailable, users can upload a short audio file (maximum 2.8 MB per request) for Groq Whisper transcription, with OpenAI Whisper as a provider fallback.
- Users can upload a local video file for browser-side sampling of up to six frames. The frames are analyzed with Gemini Vision, with OpenAI Vision as fallback.
- PDF uploads extract selectable page text; scanned pages without selectable text can use Vision AI OCR on up to six pages. PowerPoint (.pptx) uploads extract slide text in the browser.
- Audio, video visual analysis, PDF/PPT and pasted transcript content are merged with source headings. Exact repeated paragraphs are removed before note generation.
- Frame/document OCR and media extraction use the same configured Gemini/OpenAI provider keys. Keep provider keys server-side; never add them to frontend environment variables.
- Frame analysis does not download or bypass YouTube restrictions. For a YouTube URL, the user must provide a locally accessible video/audio file if caption extraction is unavailable.
- Manual transcript paste remains available. The merged source text is sent to the same notes-generation pipeline.


## Long media (optional Google Cloud deployment)

A separate background worker supports direct-to-cloud uploads for audio up to 30 MB and videos up to 2 GB / 5 hours. It transcribes audio in chunks and performs Tesseract OCR on one video frame every second (up to 18,000 frames). It uses Cloud Storage, Firestore, Pub/Sub, a Cloud Run dispatcher and a long-running Cloud Run Job. See [Long Media Worker Setup](docs/LONG_MEDIA_WORKER.md) for deployment, IAM, CORS and environment configuration.

This integration is not active until Google Cloud resources and Vercel environment variables are configured. It processes uploaded media files; it does not download media from YouTube URLs or bypass YouTube restrictions.
