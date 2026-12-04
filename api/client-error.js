import crypto from "node:crypto";
import { enforceRateLimit, enforceRequestBodySize, setApiSecurityHeaders } from "../lib/rate-limit.js";

function sentryEndpoint(dsn) {
  const url = new URL(dsn);
  const projectId = url.pathname.split("/").filter(Boolean).pop();
  if (!["https:", "http:"].includes(url.protocol) || !url.username || !projectId) throw new Error("Invalid Sentry DSN.");
  const prefix = url.pathname.slice(0, url.pathname.lastIndexOf("/"));
  return { url: url.origin + prefix + "/api/" + projectId + "/envelope/", publicKey: url.username, dsn: url.toString() };
}

export default async function handler(req, res) {
  setApiSecurityHeaders(res);
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ error: "Method not allowed." }); }
  if (!enforceRequestBodySize(req, res, 12_000)) return;
  if (!(await enforceRateLimit(req, res, { scope: "client-error-report", limit: 12, windowMs: 60_000 }))) return;
  if (!process.env.SENTRY_DSN) return res.status(202).json({ accepted: false, monitoringConfigured: false });
  const message = String(req.body?.message || "Client-side error").replace(/[\r\n\t]+/g, " ").slice(0, 500);
  const stack = String(req.body?.stack || "").slice(0, 3500);
  const type = String(req.body?.type || "Error").replace(/[^a-zA-Z0-9_.-]/g, "").slice(0, 80) || "Error";
  const eventId = crypto.randomBytes(16).toString("hex");
  try {
    const endpoint = sentryEndpoint(process.env.SENTRY_DSN);
    const event = {
      event_id: eventId, timestamp: new Date().toISOString(), platform: "javascript", level: "error",
      environment: process.env.SENTRY_ENVIRONMENT || process.env.VERCEL_ENV || process.env.NODE_ENV || "production",
      release: process.env.APP_RELEASE || undefined, message: { message },
      exception: { values: [{ type, value: message, ...(stack ? { stacktrace: { frames: [{ filename: "browser", function: "unhandled", instruction_addr: stack }] } } : {}) }] },
      tags: { app: "notemap-ai", source: "browser" }
    };
    const envelope = JSON.stringify({ event_id: eventId, sent_at: new Date().toISOString(), dsn: endpoint.dsn }) + "\n" +
      JSON.stringify({ type: "event", content_type: "application/json" }) + "\n" + JSON.stringify(event) + "\n";
    const response = await fetch(endpoint.url, {
      method: "POST", headers: { "Content-Type": "application/x-sentry-envelope", "X-Sentry-Auth": "Sentry sentry_version=7, sentry_client=notemap-ai/1.0, sentry_key=" + endpoint.publicKey },
      body: envelope, signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new Error("Sentry rejected event with status " + response.status);
    return res.status(202).json({ accepted: true });
  } catch (error) {
    console.error("[ERROR MONITORING] Event forwarding failed:", error.message);
    return res.status(202).json({ accepted: false });
  }
}
