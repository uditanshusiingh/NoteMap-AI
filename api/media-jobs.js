import { randomUUID } from "node:crypto";
import { Storage } from "@google-cloud/storage";
import { Firestore, FieldValue } from "@google-cloud/firestore";
import { PubSub } from "@google-cloud/pubsub";
import { enforceRateLimit, setApiSecurityHeaders } from "../lib/rate-limit.js";

const AUDIO_LIMIT = 30 * 1024 * 1024;
const VIDEO_LIMIT = 2 * 1024 * 1024 * 1024;
const ALLOWED_TYPES = new Set([
  "audio/mpeg", "audio/mp4", "audio/wav", "audio/x-wav", "audio/webm", "audio/ogg",
  "video/mp4", "video/webm", "video/quicktime", "video/x-matroska"
]);

let clients;
function getClients() {
  if (clients) return clients;
  const projectId = process.env.GCP_PROJECT_ID;
  const bucketName = process.env.GCS_MEDIA_BUCKET;
  const serviceAccountRaw = process.env.GCP_SERVICE_ACCOUNT_JSON;
  if (!projectId || !bucketName || !serviceAccountRaw) {
    const error = new Error("Long-media processing is not configured. Add the Google Cloud project, service account and storage bucket settings.");
    error.status = 503;
    throw error;
  }
  let credentials;
  try { credentials = JSON.parse(serviceAccountRaw); }
  catch { throw new Error("GCP_SERVICE_ACCOUNT_JSON must contain valid service-account JSON."); }
  clients = {
    storage: new Storage({ projectId, credentials }),
    firestore: new Firestore({ projectId, credentials }),
    pubsub: new PubSub({ projectId, credentials }),
    bucketName
  };
  return clients;
}

function sendError(res, error) {
  const status = Number(error.status) || 500;
  if (status >= 500) console.error("[MEDIA JOB API]", error);
  return res.status(status).json({
    error: status === 500 ? "Media job request failed. Please try again." : error.message
  });
}

export default async function handler(req, res) {
  setApiSecurityHeaders(res);
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed." });
  }
  if (!(await enforceRateLimit(req, res, { scope: "long-media-jobs", limit: 8 }))) return;

  try {
    const { storage, firestore, pubsub, bucketName } = getClients();
    const action = String(req.body?.action || "");
    const jobs = firestore.collection("mediaJobs");

    if (action === "create") {
      const fileName = String(req.body?.fileName || "media-upload").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120);
      const contentType = String(req.body?.contentType || "").toLowerCase();
      const size = Number(req.body?.size);
      if (!ALLOWED_TYPES.has(contentType)) return res.status(415).json({ error: "Unsupported media type. Upload MP3, WAV, M4A, WEBM, OGG, MP4, MOV or MKV." });
      if (!Number.isSafeInteger(size) || size <= 0) return res.status(400).json({ error: "A valid file size is required." });
      const isAudio = contentType.startsWith("audio/");
      const limit = isAudio ? AUDIO_LIMIT : VIDEO_LIMIT;
      if (size > limit) return res.status(413).json({ error: isAudio ? "Audio uploads are limited to 30 MB." : "Video upload exceeds the 2 GB limit." });

      const jobId = randomUUID();
      const objectName = `incoming/${jobId}/${fileName}`;
      const file = storage.bucket(bucketName).file(objectName);
      const [uploadUrl] = await file.getSignedUrl({
        version: "v4", action: "write", expires: Date.now() + 15 * 60 * 1000,
        contentType
      });
      await jobs.doc(jobId).create({
        status: "awaiting-upload", stage: "upload", progressPercent: 0,
        bucket: bucketName, object: objectName, fileName, contentType,
        expectedBytes: size, createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(), attempts: 0
      });
      return res.status(200).json({ jobId, uploadUrl, method: "PUT", requiredHeaders: { "Content-Type": contentType }, expiresInSeconds: 900 });
    }

    if (action === "submit") {
      const jobId = String(req.body?.jobId || "");
      if (!/^[0-9a-f-]{36}$/i.test(jobId)) return res.status(400).json({ error: "Invalid media job ID." });
      const ref = jobs.doc(jobId);
      const snapshot = await ref.get();
      if (!snapshot.exists) return res.status(404).json({ error: "Media job not found." });
      const job = snapshot.data();
      if (job.status !== "awaiting-upload") return res.status(409).json({ error: "This media job has already been submitted." });
      const file = storage.bucket(job.bucket).file(job.object);
      const [exists] = await file.exists();
      if (!exists) return res.status(400).json({ error: "Upload not found. Complete the direct cloud upload first." });
      const [metadata] = await file.getMetadata();
      if (Number(metadata.size) !== Number(job.expectedBytes) || metadata.contentType !== job.contentType) {
        return res.status(400).json({ error: "Uploaded file size or media type does not match the upload request." });
      }
      const topic = process.env.GCP_MEDIA_JOBS_TOPIC || "notemap-media-jobs";
      await pubsub.topic(topic).publishMessage({
        json: { jobId, bucket: job.bucket, object: job.object, language: String(req.body?.language || "").slice(0, 12) }
      });
      await ref.update({ status: "queued", stage: "queued", updatedAt: FieldValue.serverTimestamp() });
      return res.status(202).json({ jobId, status: "queued", message: "Media queued for background processing." });
    }

    if (action === "status") {
      const jobId = String(req.body?.jobId || "");
      if (!/^[0-9a-f-]{36}$/i.test(jobId)) return res.status(400).json({ error: "Invalid media job ID." });
      const snapshot = await jobs.doc(jobId).get();
      if (!snapshot.exists) return res.status(404).json({ error: "Media job not found." });
      const job = snapshot.data();
      const result = {
        jobId, status: job.status, stage: job.stage,
        progressPercent: job.progressPercent || 0,
        framesProcessed: job.framesProcessed || 0, totalFrames: job.totalFrames || 0,
        durationSeconds: job.durationSeconds || 0,
        error: job.status === "failed" ? job.error : undefined
      };
      if (job.status === "completed" && job.outputObject) {
        const [downloadUrl] = await storage.bucket(job.bucket).file(job.outputObject).getSignedUrl({
          version: "v4", action: "read", expires: Date.now() + 15 * 60 * 1000
        });
        result.downloadUrl = downloadUrl;
        result.transcriptCharacters = job.transcriptCharacters || 0;
        result.ocrCharacters = job.ocrCharacters || 0;
      }
      return res.status(200).json(result);
    }

    return res.status(400).json({ error: "Unknown action. Use create, submit or status." });
  } catch (error) {
    return sendError(res, error);
  }
}
