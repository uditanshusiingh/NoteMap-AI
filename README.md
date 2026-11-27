# NoteMap AI

AI-powered study notes from YouTube lectures or pasted transcripts.

## Stack

- React 19 + Vite 7
- Bootstrap 5 + custom CSS
- Vercel serverless API functions
- Multi-provider AI routing with automatic provider/model fallback (Groq, Gemini, Cerebras, OpenRouter, DeepSeek, Mistral, Together, SambaNova, Fireworks, OpenAI, Anthropic, and xAI)
- YouTube transcript extraction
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

Never commit `.env.local` or any file containing real API keys.

## Current implementation

Implemented:
- Responsive dashboard and note-generation interface
- YouTube URL validation and optional pasted transcript
- YouTube caption retrieval attempt
- Detailed, revision, and interview note styles
- Hindi, English, and Hinglish output selection
- Multi-provider Markdown generation with automatic model/provider fallback and transcript chunking
- Markdown rendering, TXT download, and PDF export
- MongoDB connection helper, health endpoint, and User/Note schemas

Not yet implemented:
- Signup/login and server-side authentication
- Persisting generated notes and collections to MongoDB
- Cross-device note sync
- Server-side rate limiting, quotas, and abuse protection
- Billing, admin controls, and automated tests

Notes and collections currently live in browser memory and are not persisted across a page refresh. Settings are stored in localStorage.

## Production checklist

Before making the public generation endpoint broadly available:
- Add authentication and authorize every note read/write by verified user ID.
- Add per-user/IP rate limits and request-size limits.
- Add usage quotas, cost monitoring, and abuse protection.
- Validate and constrain all request fields on the server.
- Add robust transcript-provider fallback and automated tests.
- Configure multiple AI provider keys and monitor provider quotas, latency, and billing.
- Add error monitoring and privacy/retention controls.
