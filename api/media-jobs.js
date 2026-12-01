import { randomUUID, createHmac, createHash } from "node:crypto";
import { enforceRateLimit, setApiSecurityHeaders } from "../lib/rate-limit.js";
import { connectDB } from "../lib/db.js";
import { MediaJob } from "../lib/models.js";

const AUDIO_LIMIT = 30 * 1024 * 1024;
const VIDEO_LIMIT = 2 * 1024 * 1024 * 1024;
const ALLOWED_TYPES = new Set([
  "audio/mpeg", "audio/mp4", "audio/m4a", "audio/x-m4a", "audio/wav", "audio/x-wav", "audio/webm", "audio/ogg",
  "video/mp4", "video/webm", "video/quicktime", "video/x-matroska"
]);

function config() {
  const accountId = process.env.R2_ACCOUNT_ID;
  const bucket = process.env.R2_BUCKET_NAME;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  if (!accountId || !bucket || !accessKeyId || !secretAccessKey) {
    const error = new Error("Long-media processing is not configured. Add R2_ACCOUNT_ID, R2_BUCKET_NAME, R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY.");
    error.status = 503;
    throw error;
  }
  return { accountId, bucket, accessKeyId, secretAccessKey, host: accountId + ".r2.cloudflarestorage.com" };
}

function encode(value) {
  return encodeURIComponent(value).replace(/[!'()*]/g, char => "%" + char.charCodeAt(0).toString(16).toUpperCase());
}

function hmac(key, value, encoding) {
  return createHmac("sha256", key).update(value, "utf8").digest(encoding);
}

function signedObjectUrl(cfg, objectName, method, expiresIn = 900) {
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const date = amzDate.slice(0, 8);
  const region = "auto";
  const service = "s3";
  const scope = date + "/" + region + "/" + service + "/aws4_request";
  const uri = "/" + encode(cfg.bucket) + "/" + objectName.split("/").map(encode).join("/");
  const params = {
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": cfg.accessKeyId + "/" + scope,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(expiresIn),
    "X-Amz-SignedHeaders": "host"
  };
  const canonicalQuery = Object.entries(params)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => encode(key) + "=" + encode(value))
    .join("&");
  const canonicalHeaders = "host:" + cfg.host + "\n";
  const canonicalRequest = method + "\n" + uri + "\n" + canonicalQuery + "\n" +
    canonicalHeaders + "host\nUNSIGNED-PAYLOAD";
  const hash = createHash("sha256").update(canonicalRequest).digest("hex");
  const stringToSign = "AWS4-HMAC-SHA256\n" + amzDate + "\n" + scope + "\n" + hash;
  const dateKey = hmac("AWS4" + cfg.secretAccessKey, date);
  const regionKey = hmac(dateKey, region);
  const serviceKey = hmac(regionKey, service);
  const signingKey = hmac(serviceKey, "aws4_request");
  const signature = createHmac("sha256", signingKey).update(stringToSign, "utf8").digest("hex");
  return "https://" + cfg.host + uri + "?" + canonicalQuery + "&X-Amz-Signature=" + signature;
}

async function verifyUploadedObject(cfg, objectName, expectedBytes, expectedType) {
  const url = signedObjectUrl(cfg, objectName, "HEAD");
  const response = await fetch(url, { method: "HEAD" });
  if (!response.ok) throw new Error("Uploaded media could not be verified in object storage.");
  const actualBytes = Number(response.headers.get("content-length") || 0);
  const actualType = String(response.headers.get("content-type") || "").toLowerCase();
  if (actualBytes !== Number(expectedBytes) || actualType !== expectedType) {
    const error = new Error("Uploaded file size or media type does not match the upload request.");
    error.status = 400;
    throw error;
  }
}

function sendError(res, error) {
  const status = Number(error.status) || 500;
  if (status >= 500) console.error("[MEDIA JOB API]", error);
  return res.status(status).json({ error: status === 500 ? "Media job request failed. Please try again." : error.message });
}

export default async function handler(req, res) {
  setApiSecurityHeaders(res);
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed." });
  }
  if (!(await enforceRateLimit(req, res, { scope: "long-media-jobs", limit: 8 }))) return;

  try {
    const cfg = config();
    await connectDB();
    const action = String(req.body?.action || "");

    if (action === "create") {
      const fileName = String(req.body?.fileName || "media-upload").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120);
      const contentType = String(req.body?.contentType || "").toLowerCase();
      const size = Number(req.body?.size);
      if (!ALLOWED_TYPES.has(contentType)) return res.status(415).json({ error: "Unsupported media type. Upload MP3, WAV, M4A, WEBM, OGG, MP4, MOV or MKV." });
      if (!Number.isSafeInteger(size) || size <= 0) return res.status(400).json({ error: "A valid file size is required." });
      const isAudio = contentType.startsWith("audio/");
      if (size > (isAudio ? AUDIO_LIMIT : VIDEO_LIMIT)) return res.status(413).json({ error: isAudio ? "Audio uploads are limited to 30 MB." : "Video uploads are limited to 2 GB." });

      const jobId = randomUUID();
      const object = "incoming/" + jobId + "/" + fileName;
      const uploadUrl = signedObjectUrl(cfg, object, "PUT", 3600);
      await MediaJob.create({
        jobId, status: "awaiting-upload", stage: "upload", progressPercent: 0,
        bucket: cfg.bucket, object, fileName, contentType, expectedBytes: size,
        language: String(req.body?.language || "").slice(0, 12), attempts: 0
      });
      return res.status(200).json({ jobId, uploadUrl, method: "PUT", requiredHeaders: { "Content-Type": contentType }, expiresInSeconds: 3600 });
    }

    const jobId = String(req.body?.jobId || "");
    if (!/^[0-9a-f-]{36}$/i.test(jobId)) return res.status(400).json({ error: "Invalid media job ID." });

    if (action === "submit") {
      const job = await MediaJob.findOne({ jobId }).lean();
      if (!job) return res.status(404).json({ error: "Media job not found." });
      if (job.status !== "awaiting-upload") return res.status(409).json({ error: "This media job has already been submitted." });
      await verifyUploadedObject(cfg, job.object, job.expectedBytes, job.contentType);
      const queued = await MediaJob.findOneAndUpdate(
        { jobId, status: "awaiting-upload" },
        { $set: { status: "queued", stage: "queued", updatedAt: new Date() } },
        { new: true }
      );
      if (!queued) return res.status(409).json({ error: "This media job has already been submitted." });
      return res.status(202).json({ jobId, status: "queued" });
    }

    if (action === "status") {
      const job = await MediaJob.findOne({ jobId }).lean();
      if (!job) return res.status(404).json({ error: "Media job not found." });
      const result = {
        jobId, status: job.status, stage: job.stage,
        progressPercent: Number(job.progressPercent || 0),
        framesProcessed: Number(job.framesProcessed || 0), totalFrames: Number(job.totalFrames || 0),
        durationSeconds: Number(job.durationSeconds || 0),
        error: job.status === "failed" ? job.error : undefined
      };
      if (job.status === "completed" && job.outputObject) {
        result.downloadUrl = signedObjectUrl(cfg, job.outputObject, "GET", 3600);
        result.transcriptCharacters = Number(job.transcriptCharacters || 0);
        result.ocrCharacters = Number(job.ocrCharacters || 0);
      }
      return res.status(200).json(result);
    }
    return res.status(400).json({ error: "Unknown action. Use create, submit or status." });
  } catch (error) {
    return sendError(res, error);
  }
}
