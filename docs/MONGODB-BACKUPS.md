# MongoDB backup and restore operations

The repository includes an encrypted logical backup workflow at `.github/workflows/mongodb-backup.yml`. It runs daily at 02:00 UTC and can also be started manually from GitHub Actions.

## Required GitHub Actions secrets

Add these under **Repository → Settings → Secrets and variables → Actions**. Never paste their values into chat or commit them.

- `MONGODB_URI`: production MongoDB connection string. Use a dedicated database user with read access to the application database.
- `BACKUP_ENCRYPTION_KEY`: 64 hexadecimal characters (32 random bytes) used for AES-256-GCM encryption. Store a separate secure copy outside GitHub.
- `RESTORE_TEST_MONGODB_URI`: optional but required for restore verification. It must point to an isolated test/staging database whose database name contains `restore`, `staging`, or `test`. It must not be the production database.

The workflow exports application collections, encrypts the backup before creating a 30-day GitHub Actions artifact, restores the same encrypted backup into the isolated test database, checks record counts, and verifies that user-owned records reference existing users. If the required secrets are absent, the workflow reports a warning and skips the backup; it does not claim that a backup was created.

## MongoDB Atlas protection

This workflow is an application-level encrypted export. Also enable **Atlas Cloud Backup / continuous backup** for the production cluster in Atlas, configure a retention policy that meets the product's recovery objectives, and restrict who can restore or download snapshots. Atlas backup availability and retention depend on the cluster tier and Atlas project configuration.

## Restore procedure

1. Create a separate restore/staging database or cluster. Do not use the production database as the restore target.
2. Add the target connection string as `RESTORE_TEST_MONGODB_URI`.
3. Run the **Encrypted MongoDB backup and restore test** workflow manually.
4. Confirm the restore and ownership-integrity checks pass before relying on the backup.
5. For an incident, download the encrypted artifact, keep the decryption key private, and restore only to a separately reviewed target first. Do not overwrite production without a separately approved recovery plan.

The GitHub artifact is encrypted at rest by the application before upload and expires after 30 days. Atlas snapshots remain the primary production disaster-recovery mechanism; do not treat the artifact workflow as a replacement for Atlas Cloud Backup.
