import { createHash } from "node:crypto";
import { isIP } from "node:net";
import jwt from "jsonwebtoken";

const localWindows = new Map();
const WINDOW_MS = 60_000;

function getClientIp(req) {
  // Vercel overwrites x-real-ip at its edge. Do not trust arbitrary
  // x-forwarded-for values supplied by clients.
  const platformIp = req.headers?.["x-real-ip"];
  if (typeof platformIp === "string" && isIP(platformIp.trim())) return platformIp.trim();
  if (process.env.NODE_ENV !== "production") {
    const localIp = req.socket?.remoteAddress;
    if (typeof localIp === "string" && isIP(localIp)) return localIp;
  }
  return null;
}
function hash(value) {
  return createHash("sha256").update(String(value)).digest("hex").slice(0, 32);
}
function getVerifiedSessionUserId(req) {
  const secret = process.env.AUTH_JWT_SECRET;
  if (!secret || secret.length < 32) return null;
  const raw = req.headers?.cookie || "";
  const entry = raw.split(";").map(part => part.trim()).find(part => part.startsWith("notemap_session="));
  if (!entry) return null;
  let token;
  try { token = decodeURIComponent(entry.slice("notemap_session=".length)); } catch { return null; }
  try {
    const payload = jwt.verify(token, secret, { issuer: "notemap-ai", audience: "notemap-ai-web" });
    return typeof payload?.sub === "string" && payload.sub ? payload.sub : null;
  } catch {
    return null;
  }
}
function applyHeaders(res, limit, remaining, retryAfter, policy) {
  res.setHeader("X-RateLimit-Limit", String(limit));
  res.setHeader("X-RateLimit-Remaining", String(Math.max(0, remaining)));
  res.setHeader("X-RateLimit-Policy", policy);
  if (retryAfter > 0) res.setHeader("Retry-After", String(Math.ceil(retryAfter / 1000)));
}

const SLIDING_WINDOW_SCRIPT = [
  "local window=tonumber(ARGV[1])",
  "local max=tonumber(ARGV[2])",
  "local now=tonumber(ARGV[3])",
  "local retry=window",
  "local minRemaining=max",
  "for i,k in ipairs(KEYS) do",
  " redis.call('ZREMRANGEBYSCORE',k,'-inf',now-window)",
  " local count=redis.call('ZCARD',k)",
  " if count>=max then",
  "  local first=redis.call('ZRANGE',k,0,0,'WITHSCORES')",
  "  if first[2] then retry=math.min(retry,math.max(1,window-(now-tonumber(first[2])))) end",
  "  return {0,retry,0}",
  " end",
  " minRemaining=math.min(minRemaining,max-count-1)",
  "end",
  "for i,k in ipairs(KEYS) do",
  " redis.call('ZADD',k,now,tostring(now)..'-'..tostring(i)..'-'..tostring(redis.call('INCR','notemap:rate:seq')))",
  " redis.call('PEXPIRE',k,window)",
  "end",
  "return {1,0,minRemaining}"
].join("\n");

/**
 * Distributed sliding-window limits. Every request consumes an IP bucket;
 * authenticated routes can additionally pass userId to consume a user bucket.
 * Production never degrades to per-instance memory if Redis/IP is unavailable.
 */
export async function enforceRateLimit(req, res, {
  scope, limit = 10, windowMs = WINDOW_MS, userId = getVerifiedSessionUserId(req)
}) {
  if (!/^[a-z0-9:_-]{1,80}$/i.test(String(scope || "")) ||
      !Number.isInteger(limit) || limit < 1 ||
      !Number.isInteger(windowMs) || windowMs < 1000) {
    res.status(500).json({ error: "Rate-limit policy is misconfigured." });
    return false;
  }

  const ip = getClientIp(req);
  const redisUrl = process.env.UPSTASH_REDIS_REST_URL;
  const redisToken = process.env.UPSTASH_REDIS_REST_TOKEN;
  const production = process.env.NODE_ENV === "production";
  if (production && (!ip || !redisUrl || !redisToken)) {
    res.status(503).json({ error: "Request protection is temporarily unavailable." });
    return false;
  }

  const keys = [];
  if (ip) keys.push("notemap:rate:" + scope + ":ip:" + hash(ip));
  if (userId) keys.push("notemap:rate:" + scope + ":user:" + hash(userId));
  if (!keys.length) {
    res.status(503).json({ error: "Request protection is temporarily unavailable." });
    return false;
  }

  if (redisUrl && redisToken) {
    try {
      const response = await fetch(redisUrl.replace(/\/$/, ""), {
        method: "POST",
        headers: { Authorization: "Bearer " + redisToken, "Content-Type": "application/json" },
        signal: AbortSignal.timeout(2500),
        body: JSON.stringify(["EVAL", SLIDING_WINDOW_SCRIPT, String(keys.length),
          ...keys, String(windowMs), String(limit), String(Date.now())])
      });
      const payload = await response.json();
      if (!response.ok || payload.error || !Array.isArray(payload.result))
        throw new Error("Rate-limit store request failed");
      const [allowed, retryAfter, remaining] = payload.result.map(Number);
      applyHeaders(res, limit, remaining, allowed ? 0 : retryAfter,
        userId ? "upstash-ip-user-sliding-window" : "upstash-ip-sliding-window");
      if (!allowed) {
        res.status(429).json({ error: "Too many requests. Please wait before trying again." });
        return false;
      }
      return true;
    } catch (error) {
      console.error("[RATE LIMIT] Shared store unavailable:", error.message);
      if (production) {
        res.status(503).json({ error: "Request protection is temporarily unavailable. Please try again shortly." });
        return false;
      }
    }
  } else if (production) {
    res.status(503).json({ error: "Request protection is not configured." });
    return false;
  }

  // Development-only fallback; serverless memory is never accepted in production.
  const now = Date.now();
  let allowed = true;
  let remaining = limit;
  let retryAfter = 0;
  for (const key of keys) {
    const localKey = key + ":" + windowMs;
    let bucket = localWindows.get(localKey);
    if (!bucket || now - bucket.startedAt >= windowMs) {
      bucket = { startedAt: now, count: 0 };
      localWindows.set(localKey, bucket);
    }
    bucket.count += 1;
    remaining = Math.min(remaining, limit - bucket.count);
    if (bucket.count > limit) {
      allowed = false;
      retryAfter = Math.max(retryAfter, windowMs - (now - bucket.startedAt));
    }
  }
  if (localWindows.size > 5000) {
    for (const [key, bucket] of localWindows)
      if (now - bucket.startedAt >= windowMs) localWindows.delete(key);
  }
  applyHeaders(res, limit, remaining, retryAfter, "development-instance-local");
  if (!allowed) {
    res.status(429).json({ error: "Too many requests. Please wait before trying again." });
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
