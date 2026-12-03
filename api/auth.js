import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { connectDB } from "../lib/db.js";
import { User } from "../lib/models.js";
import { expireUserSubscription } from "../lib/razorpay.js";
import { enforceRateLimit, enforceRequestBodySize, setApiSecurityHeaders } from "../lib/rate-limit.js";

const COOKIE_NAME = "notemap_session";
const SESSION_SECONDS = 60 * 60 * 24 * 7;
const EMAIL_PATTERN = /^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/;

function cookieOptions() {
  return [`${COOKIE_NAME}=`, "Path=/", "HttpOnly", "SameSite=Lax",
    `Max-Age=${SESSION_SECONDS}`,
    ...(process.env.NODE_ENV === "production" ? ["Secure"] : [])].join("; ");
}
function clearCookieOptions() {
  return [`${COOKIE_NAME}=`, "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0",
    ...(process.env.NODE_ENV === "production" ? ["Secure"] : [])].join("; ");
}
function readCookie(req, name) {
  const raw = req.headers?.cookie || "";
  const item = raw.split(";").map(part => part.trim()).find(part => part.startsWith(name + "="));
  if (!item) return "";
  try { return decodeURIComponent(item.slice(name.length + 1)); } catch { return ""; }
}
function publicUser(user) {
  const active = user.plan === "pro" && user.subscriptionStatus === "active" &&
    user.subscriptionExpiresAt && new Date(user.subscriptionExpiresAt) > new Date();
  return { id: String(user._id), name: user.name, email: user.email,
    plan: active ? "pro" : "free", subscriptionStatus: active ? "active" : "inactive",
    subscriptionExpiresAt: active ? user.subscriptionExpiresAt : null, createdAt: user.createdAt };
}
function getJwtSecret() {
  const secret = process.env.AUTH_JWT_SECRET;
  if (!secret || secret.length < 32) throw new Error("AUTH_JWT_SECRET must contain at least 32 characters.");
  return secret;
}
function issueSession(user, res) {
  const token = jwt.sign({ sub: String(user._id), email: user.email }, getJwtSecret(), {
    expiresIn: SESSION_SECONDS, issuer: "notemap-ai", audience: "notemap-ai-web"
  });
  res.setHeader("Set-Cookie", `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_SECONDS}${process.env.NODE_ENV === "production" ? "; Secure" : ""}`);
}

/**
 * Returns null only when there is no valid session. Configuration and database
 * failures are deliberately allowed to throw so protected routes fail closed.
 */
export async function getAuthenticatedUser(req) {
  const secret = getJwtSecret();
  const token = readCookie(req, COOKIE_NAME);
  if (!token) return null;

  let payload;
  try {
    payload = jwt.verify(token, secret, { issuer: "notemap-ai", audience: "notemap-ai-web" });
  } catch (error) {
    if (error?.name === "JsonWebTokenError" || error?.name === "TokenExpiredError" ||
        error?.name === "NotBeforeError") return null;
    throw error;
  }
  if (!payload || typeof payload.sub !== "string" || !payload.sub) return null;

  await connectDB();
  const user = await User.findById(payload.sub)
    .select("name email createdAt plan subscriptionStatus subscriptionExpiresAt").lean();
  if (!user) return null;
  return await expireUserSubscription(user);
}

export default async function handler(req, res) {
  setApiSecurityHeaders(res);
  res.setHeader("Vary", "Cookie");

  if (req.method === "GET") {
    const token = readCookie(req, COOKIE_NAME);
    if (!token) return res.status(200).json({ authenticated: false, user: null });
    try {
      if (!process.env.MONGODB_URI) throw new Error("MONGODB_URI is not configured.");
      const user = await getAuthenticatedUser(req);
      if (!user) return res.status(200).json({ authenticated: false, user: null });
      return res.status(200).json({ authenticated: true, user: publicUser(user) });
    } catch (error) {
      console.error("[AUTH] Session lookup failed:", error.message);
      return res.status(503).json({ error: "Authentication service is temporarily unavailable." });
    }
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "Method not allowed." });
  }
  if (!enforceRequestBodySize(req, res, 8 * 1024)) return;

  const action = String(req.body?.action || "").toLowerCase();
  if (!["register", "login", "logout"].includes(action))
    return res.status(400).json({ error: "Unsupported authentication action." });

  if (action !== "logout" && !(await enforceRateLimit(req, res, {
    scope: action === "login" ? "auth-login" : "auth-register",
    limit: action === "login" ? 8 : 5, windowMs: 15 * 60 * 1000
  }))) return;

  if (action === "logout") {
    res.setHeader("Set-Cookie", clearCookieOptions());
    return res.status(200).json({ ok: true });
  }

  try {
    await connectDB();
    const email = String(req.body?.email || "").trim().toLowerCase();
    const password = String(req.body?.password || "");
    if (!EMAIL_PATTERN.test(email) || email.length > 254)
      return res.status(400).json({ error: "Please enter a valid email address." });
    if (password.length < 8 || password.length > 128)
      return res.status(400).json({ error: "Password must be between 8 and 128 characters." });

    if (action === "register") {
      const name = String(req.body?.name || "").trim();
      if (name.length < 2 || name.length > 80)
        return res.status(400).json({ error: "Name must be between 2 and 80 characters." });
      const existing = await User.findOne({ email }).select("_id").lean();
      if (existing) return res.status(409).json({ error: "An account with this email already exists." });
      const passwordHash = await bcrypt.hash(password, 12);
      let user;
      try { user = await User.create({ name, email, passwordHash }); }
      catch (error) {
        if (error?.code === 11000) return res.status(409).json({ error: "An account with this email already exists." });
        throw error;
      }
      issueSession(user, res);
      return res.status(201).json({ ok: true, user: publicUser(user) });
    }

    let user = await User.findOne({ email }).select("+passwordHash");
    if (!user || !(await bcrypt.compare(password, user.passwordHash)))
      return res.status(401).json({ error: "Email or password is incorrect." });
    user = await expireUserSubscription(user.toObject());
    issueSession(user, res);
    return res.status(200).json({ ok: true, user: publicUser(user) });
  } catch (error) {
    console.error("[AUTH] Authentication request failed:", error.message);
    return res.status(503).json({ error: "Unable to complete authentication. Check server configuration and try again." });
  }
}
