# Unified release provider and environment setup

Do not commit credentials to Git. Configure these values in Vercel Project Settings → Environment Variables and GitHub repository Actions secrets as noted.

## Google sign-in

Configure a Google OAuth 2.0 Web client and add the production and Preview origins to its Authorized JavaScript origins.

- Vercel build environment: `VITE_GOOGLE_CLIENT_ID` (public client ID, exposed to the frontend by Vite)
- Vercel server environment: `GOOGLE_CLIENT_ID` (same client ID; server verifies the ID token audience)

The API verifies Google ID tokens with Google's tokeninfo endpoint, checks issuer, audience and verified email, then links the verified identity to the matching account email. No Google client secret is required for this GIS ID-token flow.

## Password reset email

Use a verified Resend sender domain/address.

- Vercel: `RESEND_API_KEY`
- Vercel: `EMAIL_FROM` (verified sender, e.g. `NoteMap AI <no-reply@your-domain>`)
- Vercel: `APP_BASE_URL` (exact public origin, e.g. `https://your-domain.example`)

Reset links expire after 30 minutes, are stored only as SHA-256 hashes, and are single-use. The forgot-password response does not disclose whether an email is registered.

## External error monitoring

Create a Sentry project and configure:

- Vercel: `SENTRY_DSN`
- Optional: `SENTRY_ENVIRONMENT` (production/preview)
- Optional: `APP_RELEASE` (release or commit identifier)

The browser reports sanitized error messages and stack text to `/api/client-error`; the server forwards events to the Sentry envelope endpoint. Do not send user note content, credentials, or request bodies to monitoring.

## Razorpay refunds and cancellation

Configure the Razorpay webhook URL as `https://YOUR_DOMAIN/api/razorpay-webhook` and enable at least:

- `payment.captured`
- `order.paid`
- `payment.refunded`
- `refund.processed`

Keep `RAZORPAY_WEBHOOK_SECRET` in Vercel and use the same secret in the Razorpay webhook configuration. Users can submit a refund request from Pro → Payment history. Requests are reviewed manually; the actual refund is issued through Razorpay Dashboard or an authorized support workflow. The signed webhook then updates payment status and recalculates Pro expiry. Do not mark a refund complete just because a user submitted a request.

Pro is currently a one-time 30-day purchase and does not auto-renew. There is no recurring subscription to cancel; refund requests are the supported cancellation remedy.

## Encrypted backup and restore verification

Add these GitHub Actions repository secrets:

- `MONGODB_URI` — production/source MongoDB URI
- `BACKUP_ENCRYPTION_KEY` — 64-character hexadecimal (32-byte) AES-256 key
- `RESTORE_TEST_MONGODB_URI` — separate disposable database whose database name contains `restore`, `staging`, or `test`

The workflow now fails instead of silently skipping when any of these values is absent. It creates an encrypted backup, restores into the isolated target, verifies collection counts and ownership references, then uploads the encrypted artifact. Never point the restore target at production.

## Final provider verification checklist

- [ ] Verify Google sign-in with a real Google account on Preview.
- [ ] Verify password reset email delivery, expiry, single-use behavior and sign-in after reset.
- [ ] Trigger a test browser error and confirm it arrives in Sentry.
- [ ] Create a Razorpay test payment, submit a refund request, issue a test refund from Razorpay, and confirm webhook reconciliation and Pro entitlement expiry.
- [ ] Manually dispatch the encrypted MongoDB backup/restore workflow and confirm the isolated restore job passes.
- [ ] Test sign-in and workspace changes from two separate browser profiles; confirm stale writes receive a conflict instead of overwriting cloud data.
- [ ] Test guest-to-account migration with existing guest notes and an already-populated account.
