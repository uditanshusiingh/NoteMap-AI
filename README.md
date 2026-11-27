# NoteMap AI

AI-powered study notes from YouTube lectures or pasted transcripts.

## Stack
- React + Vite + Bootstrap 5
- Vercel serverless API functions
- Google Gen AI SDK (`@google/genai`)
- MongoDB Atlas + Mongoose models (persistence endpoints are the next implementation milestone)
- YouTube transcript extraction
- Markdown and basic PDF export

## Run locally
1. Install Node.js 20+ (Node 22 recommended).
2. `npm install`
3. Copy `.env.example` to `.env.local` and add `GEMINI_API_KEY`.
4. `npm run dev` starts the Vite frontend.
5. To test `/api/*` routes locally, use `npx vercel dev` after `npm i -g vercel`, then open the local URL printed by Vercel.

## Deploy to Vercel
1. Push this folder to a GitHub repository.
2. Import the repository in Vercel.
3. Framework preset: Vite. Build command: `npm run build`. Output directory: `dist`.
4. Add `GEMINI_API_KEY` and optionally `GEMINI_MODEL` in Project Settings → Environment Variables.
5. Deploy. Test `/api/health`.

## Environment variables
- `GEMINI_API_KEY` — required; create in Google AI Studio. Never expose this in `VITE_*` variables.
- `GEMINI_MODEL` — optional; defaults to `gemini-3.8-flash`.
- `MONGODB_URI` — required when database-backed accounts/notes endpoints are added.
- `JWT_SECRET` — required when authentication endpoints are added.

## Current starter scope
Implemented: modern responsive dashboard, URL validation, optional pasted transcript, YouTube caption retrieval attempt, three note styles, Gemini-powered Markdown generation, Markdown download, health endpoint.

Not yet implemented: signup/login UI and API, saving generated notes to MongoDB, collections, billing, rate limiting and admin controls. The starter includes database connection and User/Note schemas as the foundation for those milestones.

## Production checklist
- Add authentication and authorize every note read/write by the verified user ID.
- Add per-user/IP rate limits and request size limits before exposing public AI generation.
- Add usage quotas, cost monitoring and abuse protection.
- Add transcript chunking for long videos and robust caption-provider fallback.
- Validate generated content and render Markdown safely.
- Add PDF generation, automated tests, error monitoring and privacy/retention controls.
