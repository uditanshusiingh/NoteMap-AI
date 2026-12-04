# NoteMap AI — Unified Learning Platform Release

This document tracks one integrated release containing the complete product roadmap. Work may be split into parallel engineering workstreams, but production rollout is intended as one release after integration and validation.

## Workstreams

### 1. Foundation, identity, and data
- [ ] Login, signup, forgot password, and Google OAuth
- [ ] Account-scoped MongoDB persistence and multi-device synchronization
- [ ] Guest workspace preservation and secure guest-to-account migration
- [ ] Backup and restore
- [ ] Recycle Bin and Global Search

### 2. Learning features
- [ ] AI Flashcards generated from saved notes
- [ ] Flip cards, difficulty rating, daily queue, spaced-repetition scheduling
- [ ] AI Study Assistant grounded in saved notes with source references
- [ ] Practice Mode and Exam Mode
- [ ] Study Calendar

### 3. Productivity and knowledge management
- [ ] Rich notes editor, highlights, annotations, images, code snippets
- [ ] Autosave and note version history
- [ ] Knowledge Graph and prerequisite relationships
- [ ] Note templates, bookmarks, import/export, Pomodoro

### 4. Learning analytics
- [ ] Study streak calendar and study-time analytics
- [ ] Subject-wise performance and quiz accuracy
- [ ] Weak/strong topic detection
- [ ] Revision completion and learning consistency

### 5. Plans and monetization
- [ ] Server-enforced Free/Pro entitlements
- [ ] Per-user AI usage quotas and usage tracking
- [ ] Razorpay checkout and server-side payment verification
- [ ] Idempotent Pro activation, expiry, cancellation/refund handling

### 6. Production readiness
- [ ] API rate limiting and authorization audit
- [ ] Input/file validation and safe PDF preview delivery
- [ ] Error monitoring and operational health checks
- [ ] Automated database backups and restore drills
- [ ] Keyboard/screen-reader accessibility
- [ ] Automated unit, integration, and E2E regression tests
- [ ] PWA installability and offline-safe behavior

## Release acceptance criteria

1. Guest-generated content remains available after signup/login without regeneration.
2. Guest PDF access is restricted to page one; no original full-document URL or alternate download path is exposed.
3. All private data reads/writes are scoped to the authenticated user on the server.
4. Pro entitlements are granted only from server-verified payment state, never client-side state.
5. Sync conflict handling prevents silent overwrite/data loss across devices.
6. Every feature includes loading, empty, error, and success states.
7. Existing functionality and the current NoteMap AI visual design are preserved.
8. CI, security checks, E2E tests, and production build pass before the unified release is merged and deployed.

## Existing implementation to extend

The repository already contains initial email/password session APIs, MongoDB workspace sync/migration, plan-usage enforcement, and Razorpay checkout/webhook foundations. Extend and test these foundations rather than creating duplicate systems.

## Deployment policy

This is one unified release scope, not six sequential production releases. Internal engineering tasks can be developed and integrated in parallel where dependencies allow. Do not deploy unfinished or unverified functionality as production-ready.
