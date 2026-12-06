import { randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { connectDB } from "../db.js";
import { User, MediaJob } from "../models.js";
import { getAuthenticatedUser } from "./auth.js";
import { enforcePlanQuota } from "../plan-limits.js";
import { enforceRateLimit, enforceRequestBodySize, setApiSecurityHeaders } from "../rate-limit.js";

function isPublicIPv4(address) {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b] = parts;
  return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168));
}
function isPublicAddress(address) {
  const version = isIP(address);
  if (version === 4) return isPublicIPv4(address);
  if (version === 6) return /^2[0-9a-f]{3}:|^3[0-9a-f]{3}:/i.test(address);
  return false;
}
async function validatePublicVideoUrl(value) {
  let parsed;
  try { parsed = new URL(String(value || "").trim()); } catch { return false; }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password ||
      parsed.port || parsed.hostname.length > 253 || parsed.href.length > 4096) return false;
  const host = parsed.hostname.toLowerCase().replace(/\\.$/, "");
  if (!host || host === "localhost" || !host.includes(".") || host.endsWith(".local") ||
      host.endsWith(".internal") || isIP(host)) return false;
  try {
    const records = await lookup(host, { all: true, verbatim: true });
    return records.length > 0 && records.every((record) => isPublicAddress(record.address));
  } catch { return false; }
}

function isPro(user) {
  return user.plan === "pro" && user.subscriptionStatus === "active" &&
    user.subscriptionExpiresAt && new Date(user.subscriptionExpiresAt).getTime() > Date.now();
}

async function dispatchGitHubWorker(jobId) {
  const token = process.env.NOTEMAP_GITHUB_ACTIONS_TOKEN;
  if (!token) return false;
  const repository = process.env.NOTEMAP_GITHUB_REPOSITORY || "uditanshusiingh/NoteMap-AI";
  const workflow = process.env.NOTEMAP_GITHUB_WORKFLOW || "youtube-transcription.yml";
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository) ||
      !/^[A-Za-z0-9_.-]+\.yml$/.test(workflow)) {
    throw new Error("GitHub Actions dispatch configuration is invalid.");
  }
  const response = await fetch(
    `https://api.github.com/repos/${repository}/actions/workflows/${workflow}/dispatches`,
    {
      method: "POST",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: "Bearer " + token,
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        ref: process.env.NOTEMAP_GITHUB_REF || "main",
        inputs: { job_id: jobId }
      }),
      signal: AbortSignal.timeout(8000)
    }
  );
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error("GitHub Actions dispatch failed (HTTP " + response.status + "): " + detail.slice(0, 300));
  }
  return true;
}

export default async function handler(req, res) {
  setApiSecurityHeaders(res);
  if (!["POST", "GET"].includes(req.method)) {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "Method not allowed." });
  }
  if (req.method === "POST" && !enforceRequestBodySize(req, res, 4096)) return;

  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return res.status(401).json({
      code: "AUTHENTICATION_REQUIRED",
      error: "Please log in to use cloud YouTube transcription. Your job and transcript are private to your account."
    });
    req.authenticatedUser = user;

    if (req.method === "POST") {
      if (!(await enforceRateLimit(req, res, {
        scope: "media-job-create", limit: 5, windowMs: 60_000, userId: String(user._id)
      }))) return;

      const url = String(req.body?.url || "").trim();
      if (!(await validatePublicVideoUrl(url))) return res.status(400).json({
        error: "Enter a valid public HTTPS video URL. Private, local-network and non-public URLs are not supported."
      });

      await connectDB();
      const workerStatus = await User.db.db.collection("worker_status").findOne({ _id: "youtube-transcription" });
      const heartbeatAt = workerStatus?.lastSeenAt ? new Date(workerStatus.lastSeenAt).getTime() : 0;
      const pollingWorkerOnline = Boolean(heartbeatAt && Date.now() - heartbeatAt <= 90_000);
      const actionsConfigured = Boolean(process.env.NOTEMAP_GITHUB_ACTIONS_TOKEN);
      if (!pollingWorkerOnline && !actionsConfigured) return res.status(503).json({
        code: "CLOUD_MEDIA_WORKER_UNAVAILABLE",
        error: "Cloud transcription is not online yet. Please try again later; your laptop will not be used for processing."
      });
      const maxActive = isPro(user) ? 2 : 1;
      const reserved = await User.findOneAndUpdate(
        { _id: user._id, $or: [{ activeMediaJobs: { $lt: maxActive } }, { activeMediaJobs: { $exists: false } }] },
        { $inc: { activeMediaJobs: 1 } },
        { new: true }
      ).select("_id").lean();
      if (!reserved) return res.status(429).json({
        code: "ACTIVE_MEDIA_JOB_LIMIT",
        error: isPro(user)
          ? "You already have the maximum number of active media jobs. Wait for one to finish."
          : "You already have an active media job. Wait for it to finish before starting another."
      });

      try {
        if (!(await enforcePlanQuota(req, res, "mediaTranscriptions"))) {
          await User.updateOne({ _id: user._id, activeMediaJobs: { $gt: 0 } }, { $inc: { activeMediaJobs: -1 } });
          return;
        }
        const jobId = randomUUID();
        const job = await MediaJob.create({
          jobId, userId: user._id, sourceUrl: url,
          status: "queued", stage: "Waiting for a cloud worker",
          progressPercent: 0, expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
        });

        let dispatched = false;
        if (actionsConfigured) {
          try {
            dispatched = await dispatchGitHubWorker(job.jobId);
          } catch (dispatchError) {
            console.error("[MEDIA JOB DISPATCH]", dispatchError.message);
            // Keep the MongoDB queue intact when Railway is still available as a fallback.
            if (!pollingWorkerOnline) {
              const failedBeforeClaim = await MediaJob.updateOne(
                { jobId: job.jobId, status: "queued" },
                { $set: { status: "failed", stage: "Worker dispatch failed",
                           error: "The cloud worker could not be started. Please retry shortly.",
                           activeSlotReleased: true, updatedAt: new Date() } }
              );
              if (failedBeforeClaim.modifiedCount) {
                await User.updateOne(
                  { _id: user._id, activeMediaJobs: { $gt: 0 } },
                  { $inc: { activeMediaJobs: -1 } }
                );
                return res.status(503).json({
                  code: "CLOUD_MEDIA_DISPATCH_FAILED",
                  error: "Cloud transcription could not start. Please retry in a moment."
                });
              }
              // A stale-heartbeat Railway replica may have claimed the job during dispatch.
              const claimedJob = await MediaJob.findOne({ jobId: job.jobId }).select("status").lean();
              if (claimedJob && ["processing", "completed"].includes(claimedJob.status)) {
                return res.status(202).json({
                  jobId: job.jobId, status: claimedJob.status, stage: "Processing on fallback worker",
                  pollAfterMs: 3000, message: "Your private cloud transcription job has been queued."
                });
              }
              return res.status(503).json({
                code: "CLOUD_MEDIA_DISPATCH_FAILED",
                error: "Cloud transcription could not start. Please retry in a moment."
              });
            }
          }
        }

        return res.status(202).json({
          jobId: job.jobId, status: job.status, stage: job.stage,
          pollAfterMs: 3000,
          message: "Your private cloud transcription job has been queued.",
          ...(dispatched ? { worker: "github-actions" } : {})
        });
      } catch (error) {
        await User.updateOne({ _id: user._id, activeMediaJobs: { $gt: 0 } }, { $inc: { activeMediaJobs: -1 } });
        throw error;
      }
    }

    if (!(await enforceRateLimit(req, res, { scope: "media-job-status", limit: 60, windowMs: 60_000, userId: String(user._id) }))) return;
    const jobId = String(req.query?.jobId || new URL(req.url, "https://notemap-ai.invalid").searchParams.get("jobId") || "");
    if (!/^[0-9a-f-]{36}$/i.test(jobId)) return res.status(400).json({ error: "A valid jobId is required." });
    await connectDB();
    const job = await MediaJob.findOne({ jobId, userId: user._id })
      .select("+transcript jobId status stage progressPercent transcript error createdAt updatedAt")
      .lean();
    if (!job) return res.status(404).json({ error: "This media job was not found for your account." });
    return res.status(200).json({
      jobId: job.jobId, status: job.status, stage: job.stage,
      progressPercent: job.progressPercent,
      ...(job.status === "completed" ? { transcript: job.transcript } : {}),
      ...(job.status === "failed" ? { error: job.error || "Cloud transcription failed." } : {}),
      updatedAt: job.updatedAt
    });
  } catch (error) {
    console.error("[MEDIA JOB API]", error);
    return res.status(503).json({ error: "Cloud media processing is temporarily unavailable. Please try again shortly." });
  }
}

export { getYouTubeVideoId };
