# GitHub Actions YouTube transcription worker

NoteMap AI can dispatch one GitHub Actions run for each authenticated YouTube media job. The runner processes only the supplied MongoDB job UUID and exits. The existing Railway polling worker can remain online as a fallback; MongoDB's atomic job claim prevents both workers from claiming the same job.

## Required GitHub repository secret

Add this repository secret under **Settings → Secrets and variables → Actions**:

- `MONGODB_URI` — the same restricted MongoDB Atlas application connection string used by the existing worker.

Optional repository secret:

- `MONGODB_DB_NAME` — set this only when the database name is not already included in the connection string.

Do not add credentials to workflow YAML or commit them to the repository.

## Required Vercel environment variable

Add this server-side Production environment variable to the Vercel project:

- `NOTEMAP_GITHUB_ACTIONS_TOKEN` — a fine-grained personal access token restricted to this repository, with **Actions: Read and write** permission. It is used only by the authenticated `/api/media-jobs` handler to call GitHub's workflow-dispatch API. Never expose it through a `VITE_` variable.

Optional Vercel variables:

- `NOTEMAP_GITHUB_REPOSITORY` — defaults to `uditanshusiingh/NoteMap-AI`.
- `NOTEMAP_GITHUB_WORKFLOW` — defaults to `youtube-transcription.yml`.
- `NOTEMAP_GITHUB_REF` — defaults to `main`; use the deployed branch containing the workflow.

After changing Vercel environment variables, redeploy the Production deployment.

## Rollout

1. Merge the GitHub Actions worker changes into the default branch.
2. Add the `MONGODB_URI` (and optional `MONGODB_DB_NAME`) Actions repository secrets.
3. Add `NOTEMAP_GITHUB_ACTIONS_TOKEN` to Vercel Production and redeploy.
4. Keep the Railway worker running. It remains a fallback while the Actions runner starts and can safely race for a job because claiming is atomic in MongoDB.
5. Submit a short public YouTube video from a signed-in NoteMap AI account.
6. Check **Actions → YouTube Transcription Worker** and verify the run completes; then verify the transcript appears in the same user's job.
7. Test a video without captions to exercise the CPU Whisper fallback. The first run may take longer while dependencies and the model cache are populated.
8. Only after repeated successful tests should you consider stopping Railway. Do not stop it merely because a workflow was dispatched.

## Runtime and cost limits

- Public repositories get free standard GitHub-hosted runner usage under GitHub's current Actions policy; GitHub may change limits and fair-use rules.
- Each job runs on a temporary GitHub-hosted Ubuntu runner and has a 350-minute workflow timeout. It is not a permanent 24/7 worker.
- Whisper fallback is CPU-based and can be slow for long videos. YouTube captions are attempted first.
- GitHub-hosted runner capacity, workflow queueing, service limits, and YouTube access can affect latency.
- A failed Actions dispatch falls back to the live Railway worker when its heartbeat is recent. If neither worker is available, the API returns a clear error rather than silently leaving a job queued.
- The workflow does not use cookies, access private videos, bypass DRM, or circumvent YouTube restrictions.

## Security

- The workflow accepts only a UUID job identifier and the worker validates it before querying MongoDB.
- The job is claimed atomically by ID and processed with the existing per-user queue ownership and transcript access rules.
- Keep the GitHub token and MongoDB URI in server-side secrets only. Rotate the fine-grained token if it is exposed.
