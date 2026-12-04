# NoteMap AI — Unified Learning Platform Release

This document tracks one integrated release containing the complete product roadmap. Work may be split into parallel engineering workstreams, but production rollout is intended as one release after integration and validation.

Status legend: **[x]** implemented in the current branch; **[~]** partially implemented or existing foundation needs further integration/verification; **[ ]** not implemented yet.

## Workstreams

### 1. Foundation, identity, and data
- [x] Login/signup plus forgot-password reset tokens and Google ID-token sign-in; email/Google provider secrets and allowed origins must be configured
- [x] Account-scoped MongoDB persistence with revision-based stale-write rejection and optimistic concurrency; final multi-device browser regression remains
- [~] Guest workspace preservation and guest-to-account migration (existing migration flow; end-to-end preservation still needs regression testing)
- [x] Encrypted backups include reset credentials and refund records; workflow now requires a separate restore-test database and validates ownership; run the workflow with configured secrets
- [x] Recycle Bin API and Learning Hub UI
- [x] Global search across supported workspace content

### 2. Learning features
- [x] AI flashcards generated from a topic, with source-text support in the API
- [x] Flashcard review ratings and spaced-repetition scheduling
- [x] AI Study Assistant answers from selected saved notes and returns source references
- [x] Practice quizzes and grading plus timed Exam Mode with saved attempts and scores
- [x] Study Calendar task creation and completion

### 3. Productivity and knowledge management
- [x] Rich Markdown editing toolbar, inline highlights, and up to 20 restorable content versions; annotations beyond text highlights remain
- [x] Save-time content version history and manual restore
- [x] Knowledge Graph concept relationships with SVG visualization and accessible text list; automatic prerequisite traversal remains
- [x] Templates, bookmarks, workspace JSON import/export and Pomodoro focus timer

### 4. Learning analytics
- [x] Study-time totals, today totals, seven-day study chart and streak calculation
- [x] Quiz averages and subject/topic-level strongest/weakest summaries
- [x] Revision completion percentage and due-flashcard count
- [~] Full subject performance history and revision consistency calendar need deeper integration

### 5. Plans and monetization
- [~] Server-side Free-plan quotas now cover notes, diagrams, quizzes and AI flashcard generation; per-user usage tracking and Razorpay checkout/payment verification exist; audit all new feature entitlements before release
- [~] Pro activation/expiry plus payment history, user refund requests, and idempotent partial/full refund webhook reconciliation; refund review is manual and end-to-end provider testing remains. Pro is a one-time 30-day purchase and does not auto-renew

### 6. Production readiness
- [x] Existing API rate limiting, server-side authorization foundations and security headers; new endpoints include auth and request limits
- [~] Existing file validation and guest PDF preview protections; complete security regression tests
- [~] Browser error reporting forwards sanitized events to Sentry when SENTRY_DSN is configured; configure and verify a live Sentry project
- [~] Encrypted backup and isolated restore workflow now fails if required secrets are missing; execute a real restore drill
- [~] Existing accessible controls; complete keyboard and screen-reader audit of new screens
- [~] Unit, security and browser E2E workflows exist; latest unified-branch runs must pass
- [x] PWA manifest, install metadata and offline-safe static app shell (API responses are never cached)

## Release acceptance criteria

1. Guest-generated content remains available after signup/login without regeneration.
2. Guest PDF access is restricted to page one; no original full-document URL or alternate download path is exposed.
3. All private data reads/writes are scoped to the authenticated user on the server.
4. Pro entitlements are granted only from server-verified payment state, never client-side state.
5. Sync conflict handling rejects stale cross-device writes, preserves local changes, and offers a deliberate migration retry.
6. Every feature includes loading, empty, error, and success states.
7. Existing functionality and the current NoteMap AI visual design are preserved.
8. CI, security checks, E2E tests, and production build pass before the unified release is merged and deployed.
9. New Learning Hub data must survive sign-in, sign-out, cross-device sync and workspace import/export without loss.

## Existing implementation to extend

The repository already contains email/password session APIs, MongoDB workspace sync/migration, plan-usage enforcement, Razorpay checkout/webhook foundations, backup workflows, quiz tools and the Study Planner. The unified branch extends those systems rather than creating duplicate systems.

## Deployment policy

This is one unified release scope, not six sequential production releases. Internal engineering tasks can be developed and integrated in parallel where dependencies allow. Do not merge or deploy unfinished or unverified functionality as production-ready.
