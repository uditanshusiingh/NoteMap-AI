import { randomUUID, createSign } from "node:crypto";
import { enforceRateLimit, setApiSecurityHeaders } from "../lib/rate-limit.js";

const AUDIO_LIMIT = 30 * 1024 * 1024;
const VIDEO_LIMIT = 2 * 1024 * 1024 * 1024;
const ALLOWED_TYPES = new Set([
  "audio/mpeg", "audio/mp4", "audio/wav", "audio/x-wav", "audio/webm", "audio/ogg",
  "video/mp4", "video/webm", "video/quicktime", "video/x-matroska"
]);
let tokenCache = { token: "", expiresAt: 0 };

function config() {
  const projectId = process.env.GCP_PROJECT_ID;
  const bucket = process.env.GCS_MEDIA_BUCKET;
  let serviceAccount;
  try { serviceAccount = JSON.parse(process.env.GCP_SERVICE_ACCOUNT_JSON || ""); }
  catch { throw new Error("GCP_SERVICE_ACCOUNT_JSON must contain valid service-account JSON."); }
  if (!projectId || !bucket || !serviceAccount.client_email || !serviceAccount.private_key) {
    const error = new Error("Long-media processing is not configured. Add GCP_PROJECT_ID, GCS_MEDIA_BUCKET and GCP_SERVICE_ACCOUNT_JSON.");
    error.status = 503;
    throw error;
  }
  return { projectId, bucket, serviceAccount };
}

function base64url(value) {
  return Buffer.from(value).toString("base64url");
}

function signJwt(claims, serviceAccount) {
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const body = base64url(JSON.stringify(claims));
  const unsigned = header + "." + body;
  const signer = createSign("RSA-SHA256");
  signer.update(unsigned);
  signer.end();
  return unsigned + "." + signer.sign(serviceAccount.private_key, "base64url");
}

async function accessToken(cfg) {
  if (tokenCache.token && tokenCache.expiresAt > Date.now() + 60000) return tokenCache.token;
  const now = Math.floor(Date.now() / 1000);
  const assertion = signJwt({
    iss: cfg.serviceAccount.client_email,
    scope: "https://www.googleapis.com/auth/cloud-platform",
    aud: "https://oauth2.googleapis.com/token",
    iat: now, exp: now + 3600
  }, cfg.serviceAccount);
  const response = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error_description || "Google Cloud authentication failed.");
  tokenCache = { token: data.access_token, expiresAt: Date.now() + Number(data.expires_in || 3600) * 1000 };
  return tokenCache.token;
}

function signedStorageUrl(cfg, objectName, method, contentType = "") {
  const now = new Date();
  const date = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const day = date.slice(0, 8);
  const credential = cfg.serviceAccount.client_email + "/" + day + "/auto/storage/goog4_request";
  const path = "/" + encodeURIComponent(cfg.bucket) + "/" + objectName.split("/").map(encodeURIComponent).join("/");
  const query = new URLSearchParams({
    "X-Goog-Algorithm": "GOOG4-RSA-SHA256",
    "X-Goog-Credential": credential,
    "X-Goog-Date": date,
    "X-Goog-Expires": "900",
    "X-Goog-SignedHeaders": contentType ? "content-type;host" : "host"
  });
  const headers = contentType ? "content-type:" + contentType + "\nhost:storage.googleapis.com\n" : "host:storage.googleapis.com\n";
  const signedHeaders = contentType ? "content-type;host" : "host";
  const canonicalRequest = [method, path, query.toString(), headers, signedHeaders, "UNSIGNED-PAYLOAD"].join("\n");
  const hash = (awaitHash => awaitHash)(null);
  return { path, query, canonicalRequest, hash };
}

async function createSignedUrl(cfg, objectName, method, contentType = "") {
  const now = new Date();
  const date = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const day = date.slice(0, 8);
  const credential = cfg.serviceAccount.client_email + "/" + day + "/auto/storage/goog4_request";
  const path = "/" + encodeURIComponent(cfg.bucket) + "/" + objectName.split("/").map(encodeURIComponent).join("/");
  const query = new URLSearchParams({
    "X-Goog-Algorithm": "GOOG4-RSA-SHA256",
    "X-Goog-Credential": credential,
    "X-Goog-Date": date,
    "X-Goog-Expires": "900",
    "X-Goog-SignedHeaders": contentType ? "content-type;host" : "host"
  });
  const headers = contentType ? "content-type:" + contentType + "\nhost:storage.googleapis.com\n" : "host:storage.googleapis.com\n";
  const signedHeaders = contentType ? "content-type;host" : "host";
  const canonicalRequest = [method, path, query.toString(), headers, signedHeaders, "UNSIGNED-PAYLOAD"].join("\n");
  const cryptoHash = await import("node:crypto");
  const hash = cryptoHash.createHash("sha256").update(canonicalRequest).digest("hex");
  const stringToSign = ["GOOG4-RSA-SHA256", date, day + "/auto/storage/goog4_request", hash].join("\n");
  const signer = createSign("RSA-SHA256");
  signer.update(stringToSign);
  signer.end();
  query.set("X-Goog-Signature", signer.sign(cfg.serviceAccount.private_key, "hex"));
  return "https://storage.googleapis.com" + path + "?" + query.toString();
}

async function googleFetch(url, token, options = {}) {
  const response = await fetch(url, { ...options, headers: { Authorization: "Bearer " + token, ...(options.headers || {}) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data?.error?.message || "Google Cloud request failed.");
    error.status = response.status === 404 ? 404 : 502;
    throw error;
  }
  return data;
}

function firestoreFields(data) {
  const fields = {};
  for (const [key, value] of Object.entries(data)) {
    if (value === null || value === undefined) continue;
    if (typeof value === "string") fields[key] = { stringValue: value };
    else if (typeof value === "number") fields[key] = { integerValue: String(value) };
    else if (typeof value === "boolean") fields[key] = { booleanValue: value };
    else fields[key] = { timestampValue: value };
  }
  return fields;
}

function decodeFields(fields = {}) {
  const result = {};
  for (const [key, value] of Object.entries(fields)) {
    result[key] = value.stringValue ?? value.integerValue ?? value.doubleValue ?? value.booleanValue ?? value.timestampValue ?? null;
  }
  return result;
}

function jobUrl(cfg, jobId) {
  return "https://firestore.googleapis.com/v1/projects/" + cfg.projectId + "/databases/(default)/documents/mediaJobs/" + jobId;
}

async function writeJob(cfg, token, jobId, fields, create = false) {
  const url = create
    ? "https://firestore.googleapis.com/v1/projects/" + cfg.projectId + "/databases/(default)/documents/mediaJobs?documentId=" + jobId
    : jobUrl(cfg, jobId) + "?updateMask.fieldPaths=" + Object.keys(fields).join("&updateMask.fieldPaths=");
  return googleFetch(url, token, {
    method: create ? "POST" : "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fields: firestoreFields(fields) })
  });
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
    const token = await accessToken(cfg);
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
      const uploadUrl = await createSignedUrl(cfg, object, "PUT", contentType);
      await writeJob(cfg, token, jobId, {
        status: "awaiting-upload", stage: "upload", progressPercent: 0,
        bucket: cfg.bucket, object, fileName, contentType, expectedBytes: size,
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), attempts: 0
      }, true);
      return res.status(200).json({ jobId, uploadUrl, method: "PUT", requiredHeaders: { "Content-Type": contentType }, expiresInSeconds: 900 });
    }

    const jobId = String(req.body?.jobId || "");
    if (!/^[0-9a-f-]{36}$/i.test(jobId)) return res.status(400).json({ error: "Invalid media job ID." });
    const jobDocUrl = jobUrl(cfg, jobId);
    if (action === "submit") {
      const doc = await googleFetch(jobDocUrl, token);
      const job = decodeFields(doc.fields);
      if (job.status !== "awaiting-upload") return res.status(409).json({ error: "This media job has already been submitted." });
      const objectPath = job.object.split("/").map(encodeURIComponent).join("/");
      const metadata = await googleFetch("https://storage.googleapis.com/storage/v1/b/" + encodeURIComponent(job.bucket) + "/o/" + objectPath, token);
      if (Number(metadata.size) !== Number(job.expectedBytes) || metadata.contentType !== job.contentType) return res.status(400).json({ error: "Uploaded file size or media type does not match the upload request." });
      const topic = process.env.GCP_MEDIA_JOBS_TOPIC || "notemap-media-jobs";
      const message = Buffer.from(JSON.stringify({ jobId, bucket: job.bucket, object: job.object, language: String(req.body?.language || "").slice(0, 12) })).toString("base64");
      await googleFetch("https://pubsub.googleapis.com/v1/projects/" + cfg.projectId + "/topics/" + encodeURIComponent(topic) + ":publish", token, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages: [{ data: message }] })
      });
      await writeJob(cfg, token, jobId, { status: "queued", stage: "queued", updatedAt: new Date().toISOString() });
      return res.status(202).json({ jobId, status: "queued" });
    }

    if (action === "status") {
      const doc = await googleFetch(jobDocUrl, token);
      const job = decodeFields(doc.fields);
      const result = {
        jobId, status: job.status, stage: job.stage,
        progressPercent: Number(job.progressPercent || 0),
        framesProcessed: Number(job.framesProcessed || 0), totalFrames: Number(job.totalFrames || 0),
        durationSeconds: Number(job.durationSeconds || 0),
        error: job.status === "failed" ? job.error : undefined
      };
      if (job.status === "completed" && job.outputObject) {
        result.downloadUrl = await createSignedUrl(cfg, job.outputObject, "GET");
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
