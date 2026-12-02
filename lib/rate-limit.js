import { createHash } from "node:crypto";

const localWindows = new Map();
const WINDOW_MS = 60_000;

function getClientFingerprint(req) {
  const forwarded = req.headers?.["x-forwarded-for"];
  const ip = req.headers?.["x-real-ip"] ||
    (typeof forwarded === "string" ? forwarded.split(",").at(-1).trim() : "") ||
    req.socket?.remoteAddress || "unknown";
  return createHash("sha256").update(String(ip)).digest("hex").slice(0, 24);
}

function applyHeaders(res, limit, remaining, retryAfter, policy) {
  res.setHeader("X-RateLimit-Limit", String(limit));
  res.setHeader("X-RateLimit-Remaining", String(Math.max(0, remaining)));
  res.setHeader("X-RateLimit-Policy", policy);
  if (retryAfter > 0) res.setHeader("Retry-After", String(Math.ceil(retryAfter / 1000)));
}

/**
 * Protects public AI endpoints with an atomic Upstash sliding window when
 * UPSTASH_REDIS_REST_URL/TOKEN are configured. Local fallback is deliberately
 * best-effort only; serverless instances do not share memory.
 */
export async function enforceRateLimit(req, res, { scope, limit = 10, windowMs = WINDOW_MS, fallbackOnStoreError = false }) {
  const now = Date.now();
  const fingerprint = getClientFingerprint(req);
  const key = "notemap:rate:" + scope + ":" + fingerprint;
  const redisUrl = process.env.UPSTASH_REDIS_REST_URL;
  const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN;

  let sharedStoreFailed = false;
  if (redisUrl && redisToken) {
    const script = [
      "local k=KEYS[1]",
      "local window=tonumber(ARGV[1])",
      "local max=tonumber(ARGV[2])",
      "local now=tonumber(ARGV[3])",
      "redis.call('ZREMRANGEBYSCORE',k,'-inf',now-window)",
      "local count=redis.call('ZCARD',k)",
      "if count>=max then",
      " local first=redis.call('ZRANGE',k,0,0,'WITHSCORES')",
      " local retry=window",
      " if first[2] then retry=math.max(1,window-(now-tonumber(first[2]))) end",
      " return {0,retry,count}",
      "end",
      "redis.call('ZADD',k,now,tostring(now)..'-'..tostring(count+1))",
      "redis.call('PEXPIRE',k,window)",
      "return {1,window,count+1}"
    ].join("\n");

    try {
      const response = await fetch(redisUrl.replace(/\/$/, ""), {
        method: "POST",
        headers: { Authorization: "Bearer " + redisToken, "Content-Type": "application/json" },
        signal: AbortSignal.timeout(2500),
        body: JSON.stringify(["EVAL", script, "1", key, String(windowMs), String(limit), String(now)])
      });
      const payload = await response.json();
      if (!response.ok || payload.error || !Array.isArray(payload.result)) {
        throw new Error("Rate-limit store request failed");
      }
      const [allowed, retryAfter, count] = payload.result.map(Number);
      applyHeaders(res, limit, limit - count + (allowed ? 0 : 0), allowed ? 0 : retryAfter, "upstash-sliding-window");
      if (!allowed) {
        res.status(429).json({ error: "Too many requests. Please wait a minute before trying again." });
        return false;
      }
      return true;
    } catch (error) {
      console.error("[RATE LIMIT] Shared store unavailable:", error.message);
      if (!fallbackOnStoreError) {
        res.status(503).json({ error: "Request protection is temporarily unavailable. Please try again shortly." });
        return false;
      }
      // Continue with a strict per-instance limit for endpoints that explicitly opt in.
      // This is degraded protection during a shared-store outage, not a distributed limit.
      sharedStoreFailed = true;
    }
  }

  // Local fallback limits bursts, but is not a substitute for shared storage
  // in a serverless production deployment.
  if (localWindows.size > 5000) {
    for (const [storedKey, storedBucket] of localWindows) {
      if (now - storedBucket.startedAt >= windowMs) localWindows.delete(storedKey);
    }
  }
  let bucket = localWindows.get(key);
  if (!bucket || now - bucket.startedAt >= windowMs) {
    bucket = { startedAt: now, count: 0 };
    localWindows.set(key, bucket);
  }
  bucket.count += 1;
  const remaining = limit - bucket.count;
  const retryAfter = Math.max(0, windowMs - (now - bucket.startedAt));
  applyHeaders(res, limit, remaining, remaining < 0 ? retryAfter : 0, sharedStoreFailed ? "instance-local-fallback" : "instance-local-best-effort");
  if (remaining < 0) {
    res.status(429).json({ error: "Too many requests. Please wait a minute before trying again." });
    return false;
  }
  return true;
}


export function setApiSecurityHeaders(res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
}

export function enforceRequestBodySize(req, res, maxBytes) {
  let size = 0;
  try { size = Buffer.byteLength(JSON.stringify(req.body ?? {}), "utf8"); }
  catch {
    res.status(400).json({ error: "Request body must be valid JSON." });
    return false;
  }
  if (size > maxBytes) {
    res.status(413).json({ error: "Request body is too large. Please reduce the submitted content and try again." });
    return false;
  }
  return true;
}
