# NoteMap AI — Unified Learning Platform Release

This document tracks one integrated release containing the complete product roadmap. Work may be split into parallel engineering workstreams, but production rollout is intended as one release after integration and validation.

Status legend: **[x]** implemented in the current branch; **[~]** partially implemented or existing foundation needs further integration/verification; **[ ]** not implemented yet.

## Workstreams

### 1. Foundation, identity, and data
- [~] Login and signup UI/API; forgot password and Google OAuth still require provider setup
- [~] Account-scoped MongoDB persistence and multi-device synchronization (workspace sync foundation exists; new Learning Hub collections are account-scoped)
- [~] Guest workspace preservation and guest-to-account migration (existing migration flow; end-to-end preservation still needs regression testing)
- [~] Automated backup and restore workflows exist; run a production restore drill before release
- [x] Recycle Bin API and Learning Hub UI
- [x] Global search across supported workspace content

### 2. Learning features
- [x] AI flashcards generated from a topic, with source-text support in the API
- [x] Flashcard review ratings and spaced-repetition scheduling
- [x] AI Study Assistant answers from selected saved notes and returns source references
- [~] Practice quizzes and grading exist; dedicated timed Exam Mode still needs implementation
- [x] Study Calendar task creation and completion

### 3. Productivity and knowledge management
- [~] Existing notes library/editor and PDF/TXT export; rich editing, highlights, annotations and version history still need work
- [ ] Autosave version history and restore
- [~] Knowledge Graph concept nodes and manual relationships; graph visualization and prerequisite traversal still need work
- [x] Templates, bookmarks, workspace JSON import/export and Pomodoro focus timer

### 4. Learning analytics
- [x] Study-time totals, today totals, seven-day study chart and streak calculation
- [x] Quiz averages and subject/topic-level strongest/weakest summaries
- [x] Revision completion percentage and due-flashcard count
- [~] Full subject performance history and revision consistency calendar need deeper integration

### 5. Plans and monetization
- [~] Server-side Free-plan quotas now cover notes, diagrams, quizzes and AI flashcard generation; per-user usage tracking and Razorpay checkout/payment verification exist; audit all new feature entitlements before release
- [~] Pro activation and expiry foundations exist; refund/cancellation and full webhook lifecycle need end-to-end verification

### 6. Production readiness
- [x] Existing API rate limiting, server-side authorization foundations and security headers; new endpoints include auth and request limits
- [~] Existing file validation and guest PDF preview protections; complete security regression tests
- [ ] External error monitoring and operational health dashboard
- [~] Automated database backup workflow exists; perform and document restore drills
- [~] Existing accessible controls; complete keyboard and screen-reader audit of new screens
- [~] Unit, security and browser E2E workflows exist; latest unified-branch runs must pass
- [x] PWA manifest, install metadata and offline-safe static app shell (API responses are never cached)

## Release acceptance criteria

1. Guest-generated content remains available after signup/login without regeneration.
2. Guest PDF access is restricted to page one; no original full-document URL or alternate download path is exposed.
3. All private data reads/writes are scoped to the authenticated user on the server.
4. Pro entitlements are granted only from server-verified payment state, never client-side state.
5. Sync conflict handling prevents silent overwrite/data loss across devices.
6. Every feature includes loading, empty, error, and success states.
7. Existing functionality and the current NoteMap AI visual design are preserved.
8. CI, security checks, E2E tests, and production build pass before the unified release is merged and deployed.
9. New Learning Hub data must survive sign-in, sign-out, cross-device sync and workspace import/export without loss.

## Existing implementation to extend

The repository already contains email/password session APIs, MongoDB workspace sync/migration, plan-usage enforcement, Razorpay checkout/webhook foundations, backup workflows, quiz tools and the Study Planner. The unified branch extends those systems rather than creating duplicate systems.

## Deployment policy

This is one unified release scope, not six sequential production releases. Internal engineering tasks can be developed and integrated in parallel where dependencies allow. Do not merge or deploy unfinished or unverified functionality as production-ready.
