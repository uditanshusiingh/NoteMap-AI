# NoteMap AI

<p align="center">
  <strong>Turn lectures into structured notes, diagrams, and revision material.</strong><br />
  An AI-powered learning workspace for converting video lessons and study material into useful learning resources.
</p>

<p align="center">
  <a href="https://notemap-ai.vercel.app/">Live Application</a> ·
  <a href="https://github.com/uditanshusiingh/NoteMap-AI/issues">Report a Bug</a> ·
  <a href="https://github.com/uditanshusiingh/NoteMap-AI/issues">Request a Feature</a>
</p>

---

## Overview

**NoteMap AI** helps students turn learning content into material they can revise and practice. Provide a YouTube link, paste a transcript, or upload supported study files. NoteMap extracts available content and uses a configured AI provider to generate structured notes.

The workspace also includes tools for asking questions, creating Mermaid diagrams, generating practice quizzes, tracking study tasks, and organizing saved notes.

**Live app:** https://notemap-ai.vercel.app/

## Features

### Learning and note generation
- Generate structured notes from accessible YouTube transcripts, pasted text, and supported study files.
- Choose detailed, revision-focused, or interview-oriented note styles.
- Generate content in English, Hindi, or Hinglish.
- Render generated Markdown, including headings, lists, tables, and code blocks.
- Export notes as TXT or PDF.

### Content extraction
- Retrieve available YouTube captions/transcripts, with fallback attempts across caption tracks and languages.
- Upload audio for speech-to-text through configured AI provider credentials.
- Analyze selected frames from a locally supplied video using Vision AI/OCR.
- Extract selectable text from PDF documents and PowerPoint (.pptx) slides.
- Use Vision AI/OCR for supported scanned PDF pages.
- Paste a transcript manually whenever automatic extraction is unavailable.

### Study workspace
- **Question Solver** — ask questions and receive generated explanations.
- **AI Study Assistant** — ask questions grounded in saved notes with source references.
- **Rich note editor** — format Markdown, highlight key passages, and restore the last 20 saved content versions.
- **Visual knowledge graph** — see concept relationships as an SVG relationship map and a readable concept list.
- **Account recovery and sign-in** — email password reset and Google Identity sign-in (requires provider configuration).
- **Payment support** — review payment history and request Pro refunds; verified Razorpay refund webhooks reconcile Pro access.
- **Error monitoring** — sanitized browser errors can be forwarded to a configured Sentry project.
- **AI Diagram Studio** — create flowcharts, sequence diagrams, mindmaps, class diagrams, ER diagrams, state diagrams, and timelines.
- **Practice Quizzes and Timed Exam Mode** — generate topic-based question sets, complete timed exams, and review saved scores and explanations.
- **Study Planner** — organize study tasks and track completion.
- **Notes Library** — save notes and organize them into collections.
- **Learning Hub** — manage AI-generated flashcards, spaced repetition, study calendar, Pomodoro focus sessions, knowledge graph, bookmarks, templates, recycle bin and global workspace search.
- **Learning analytics** — track study time, streaks, revision completion, quiz averages and stronger/weaker topics.
- **Workspace portability** — import and export your learning workspace as JSON.
- **Installable PWA** — install NoteMap AI and load its cached app shell offline; authenticated APIs remain network-only.

### Flexible AI providers
NoteMap supports configurable provider priority and model preferences. Providers without credentials are skipped, and the generation layer can fall back to another configured provider when a request fails or a provider is unavailable.

Supported integrations include Groq, Google Gemini, Cerebras, OpenRouter, DeepSeek, Mistral, Together AI, SambaNova, Fireworks, OpenAI, Anthropic, and xAI. Model availability depends on each provider account and its current API offering.

### Cloud YouTube transcription worker

Authenticated YouTube transcription jobs can be dispatched to a one-job GitHub Actions runner. YouTube captions are attempted first; CPU-based faster-whisper is used only when accessible captions are unavailable. Keep the existing Railway worker available as a fallback during rollout.

See **[GitHub Actions Media Worker Setup](docs/GITHUB_ACTIONS_MEDIA_WORKER.md)** for required GitHub and Vercel secrets, rollout, limits, and verification.

### Optional local long-media processing (Windows)
For longer audio/video files, NoteMap includes an optional workflow that processes media on the user's own computer:
- Audio files up to 30 MB.
- Video files up to 2 GB and 5 hours.
- Local Whisper transcription using CPU processing.
- FFmpeg audio segmentation and video frame sampling.
- Tesseract OCR on sampled frames, including English and Hindi language packs.

This workflow uses the user's computer rather than a hosted transcription worker. See **[Local Media Worker Setup](docs/LONG_MEDIA_WORKER.md)** for requirements, installation, and troubleshooting.

---

## Tech stack

| Area | Technologies |
| --- | --- |
| Frontend | React 19, Vite 7, JavaScript |
| UI | Bootstrap 5, custom CSS |
| API | Vercel serverless functions |
| AI | Multi-provider API integration and model fallback |
| Content | Markdown rendering, TXT/PDF export |
| Database utilities | MongoDB, Mongoose |
| Local media tools | Python, faster-whisper, FFmpeg, Tesseract OCR |

---

## Getting started

### Prerequisites
- Node.js 20 or newer
- npm and Git
- At least one API key from a supported AI provider
- Vercel CLI for local development of the serverless API routes

The optional local long-media workflow has additional Windows requirements documented in **[docs/LONG_MEDIA_WORKER.md](docs/LONG_MEDIA_WORKER.md)**.

### 1. Clone the repository

```bash
git clone https://github.com/uditanshusiingh/NoteMap-AI.git
cd NoteMap-AI
```

### 2. Install dependencies

```bash
npm install
```

### 3. Configure environment variables

Create a local environment file from the example.

**Windows PowerShell**
```powershell
Copy-Item .env.example .env.local
```

**macOS / Linux**
```bash
cp .env.example .env.local
```

Open `.env.local` and add at least one valid AI provider API key. Configure only the providers you intend to use.

### 4. Start the frontend

```bash
npm run dev
```

Vite starts the frontend development server. The functions in `api/` are Vercel serverless functions, so running Vite alone does **not** execute those API routes.

### 5. Run the app with API routes locally

Install the Vercel CLI if needed:

```bash
npm install --global vercel
```

Then run:

```bash
npx vercel dev
```

Use the local URL printed by the Vercel CLI. This runs the frontend together with the Vercel API routes.

---

## Environment variables

The full commented template is available in **[.env.example](.env.example)**.

| Variable | Purpose |
| --- | --- |
| `AI_PROVIDER_ORDER` | Optional comma-separated provider priority order. |
| `AI_PROVIDER_TIMEOUT_MS` | Optional timeout per provider request; defaults to 20,000 ms. |
| `GROQ_API_KEY`, `GEMINI_API_KEY`, etc. | Credentials for the AI providers you want to enable. |
| `*_MODELS` | Optional comma-separated model preference list for a provider. |
| `MONGODB_URI` | MongoDB connection string for database-backed endpoints/utilities. |
| `GROQ_TRANSCRIPTION_MODEL` | Optional Groq transcription model override. |
| `OPENAI_TRANSCRIPTION_MODEL` | Optional OpenAI transcription model override. |
| `OPENAI_VISION_MODEL` | Optional OpenAI vision model override. |

### Security notes
- Keep API keys in server-side environment variables only.
- **Never** expose provider credentials using a `VITE_`-prefixed variable.
- Do not commit `.env.local`, secrets, access tokens, or private connection strings.
- Configure production secrets in your hosting provider's environment-variable settings.

---

## Available scripts

| Command | Description |
| --- | --- |
| `npm run dev` | Start the Vite frontend development server. |
| `npm run build` | Create the production frontend build. |
| `npm run preview` | Preview the generated Vite build locally. |
| `npm test` | Run the Node.js test suite. |

Before submitting a change, run:

```bash
npm test
npm run build
```

---

## Project structure

```text
NoteMap-AI/
├── api/                    # Vercel serverless API endpoints
├── docs/                   # Project and setup documentation
│   └── LONG_MEDIA_WORKER.md
├── lib/                    # Shared server-side utilities
├── local-media-worker/     # Optional Windows local media processor
├── public/                 # Static public assets\n│   ├── manifest.webmanifest\n│   ├── sw.js\n│   └── pwa-icon.svg
├── scripts/                # Verification and utility scripts
├── src/                    # React application source
│   ├── App.jsx
│   ├── main.jsx
│   └── styles.css
├── .env.example            # Environment variable template
├── index.html
├── package.json
└── vercel.json             # Vercel deployment configuration
```

---

## Deployment

The project is configured for **Vercel**.

1. Push the repository to GitHub.
2. Import the repository into [Vercel](https://vercel.com/).
3. Add the required AI provider keys in the Vercel project environment variables.
4. Add any optional database or service configuration required by the features you enable.
5. Deploy and verify the production URL.

The Vercel configuration applies security-related response headers and sets the configured serverless function duration. Keep production secrets in Vercel settings rather than source files.


### Account authentication foundation

The authentication API is available at `/api/auth`:
- `POST { "action": "register", "name": "...", "email": "...", "password": "..." }`
- `POST { "action": "login", "email": "...", "password": "..." }`
- `POST { "action": "logout" }`
- `GET /api/auth` returns the current session state.

Passwords are hashed with bcrypt, and sessions use a signed JWT in an HttpOnly, SameSite=Lax cookie. The API requires MongoDB and an `AUTH_JWT_SECRET` of at least 32 characters. Generate a secret with:

```bash
node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"
```

Set `AUTH_JWT_SECRET` and `MONGODB_URI` in local `.env.local` and the hosting provider's server-side environment settings. Never expose either value through a `VITE_` variable or commit it to Git. Configure the same variables in Vercel Preview and Production environments before testing account creation.

**Account workspace:** the application includes the sign-in/sign-up UI, authenticated MongoDB workspace synchronization and guest-to-account migration. The Learning Hub stores its learning collections in the account-scoped MongoDB workspace. Existing note-generation screens continue to maintain a browser-local working copy and sync it to the signed-in account. Password reset and Google OAuth are not enabled yet; they require a verified email delivery and OAuth provider configuration.

---

## Media extraction notes and limitations

- YouTube transcript extraction depends on captions being available and accessible. A video may have no captions, or YouTube may restrict transcript access.
- Audio transcription and Vision AI features require valid credentials for a supported provider unless you use the optional local long-media workflow.
- Local video analysis samples frames from a file supplied by the user; it does not download YouTube videos or bypass platform restrictions.
- PDF text extraction works best with selectable text. Scanned pages may require the supported OCR path.
- PowerPoint extraction targets `.pptx` files.
- The signed-in workspace syncs supported note and planner data to MongoDB. The Learning Hub uses authenticated account-scoped APIs for flashcards, bookmarks, knowledge graph, study sessions, calendar events, templates, recycle-bin items and analytics. Guest data remains browser-local until migrated during account signup/sign-in.
- The local media worker runs on the user's Windows computer. The computer must remain awake and the worker terminal must stay open during processing. Jobs are local to that machine.

For detailed local processing requirements and troubleshooting, read **[docs/LONG_MEDIA_WORKER.md](docs/LONG_MEDIA_WORKER.md)**.

---

## Contributing

Contributions, bug reports, and feature suggestions are welcome.

1. Fork the repository.
2. Create a branch for your change.
3. Make focused changes and add or update tests where appropriate.
4. Run `npm test` and `npm run build`.
5. Open a pull request describing the change and its verification.

For bug reports, include reproduction steps, expected behavior, actual behavior, and relevant error messages. Do not include API keys or personal data in issue reports.

## License

No license file is currently included in this repository. Until a license is added, the default copyright rules apply and reuse is not automatically granted.


## Razorpay Pro checkout setup

Configure these server-side Vercel Environment Variables for production (never expose the secret values in frontend code):

- `RAZORPAY_KEY_ID` — Razorpay Key ID.
- `RAZORPAY_KEY_SECRET` — Razorpay API secret used for order/payment verification.
- `RAZORPAY_WEBHOOK_SECRET` — a separate webhook signing secret configured in the Razorpay Dashboard.
- `RAZORPAY_PRO_AMOUNT_PAISE` — Pro price in paise (for example, `49900` means INR 499). The amount is read only by the server; clients cannot choose it.
- `RAZORPAY_CURRENCY` — optional; defaults to `INR`.

Set the Razorpay webhook URL to `https://YOUR_DOMAIN/api/razorpay-webhook` and subscribe to `payment.captured` and `order.paid` events. Use the same webhook secret in the Vercel variable. The checkout creates a server-priced Razorpay order, verifies the checkout signature and captured payment on the server, and also reconciles signed webhooks. Successful payment grants 30 days of Pro access; another successful payment extends the current expiry. The app downgrades expired or expiry-less Pro accounts to Free during authenticated session checks. This is a 30-day prepaid renewal flow, not automatic recurring billing.
