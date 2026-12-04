import { randomUUID } from "node:crypto";
import { connectDB } from "../db.js";
import { User, MediaJob } from "../models.js";
import { getAuthenticatedUser } from "./auth.js";
import { enforcePlanQuota } from "../plan-limits.js";
import { enforceRateLimit, enforceRequestBodySize, setApiSecurityHeaders } from "../rate-limit.js";

function getYouTubeVideoId(value) {
  try {
    const url = new URL(String(value || "").trim());
    if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
    const host = url.hostname.toLowerCase();
    let id = null;
    if (host === "youtu.be") id = url.pathname.split("/").filter(Boolean)[0] || null;
    else if (["youtube.com", "www.youtube.com", "m.youtube.com"].includes(host)) {
      if (url.pathname === "/watch") id = url.searchParams.get("v");
      else {
        const parts = url.pathname.split("/").filter(Boolean);
        if (["shorts", "embed", "live"].includes(parts[0])) id = parts[1] || null;
      }
    }
    return id && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
  } catch { return null; }
}

function isPro(user) {
  return user.plan === "pro" && user.subscriptionStatus === "active" &&
    user.subscriptionExpiresAt && new Date(user.subscriptionExpiresAt).getTime() > Date.now();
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
      if (!getYouTubeVideoId(url)) return res.status(400).json({
        error: "Enter a valid public HTTPS YouTube video URL. Playlists and other websites are not supported."
      });

      await connectDB();
      const workerStatus = await User.db.db.collection("worker_status").findOne({ _id: "youtube-transcription" });
      const heartbeatAt = workerStatus?.lastSeenAt ? new Date(workerStatus.lastSeenAt).getTime() : 0;
      if (!heartbeatAt || Date.now() - heartbeatAt > 90_000) return res.status(503).json({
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
        return res.status(202).json({
          jobId: job.jobId, status: job.status, stage: job.stage,
          pollAfterMs: 3000, message: "Your private cloud transcription job has been queued."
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
