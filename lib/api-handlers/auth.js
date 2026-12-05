import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { connectDB } from "../db.js";
import { User } from "../models.js";
import { expireUserSubscription } from "../razorpay.js";
import { isValidEmail } from "../email-validation.js";
import { enforceRateLimit, enforceRequestBodySize, setApiSecurityHeaders } from "../rate-limit.js";

const COOKIE_NAME = "notemap_session";
const SESSION_SECONDS = 60 * 60 * 24 * 7;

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
      // A broken/legacy session must not block the sign-in screen. Clear it and
      // let the user authenticate again; login itself still fails closed if the
      // database or authentication configuration is unavailable.
      console.error("[AUTH] Session lookup failed; clearing unusable session:", error.message);
      res.setHeader("Set-Cookie", clearCookieOptions());
      return res.status(200).json({ authenticated: false, user: null, sessionReset: true });
    }
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "Method not allowed." });
  }
  if (!enforceRequestBodySize(req, res, 8 * 1024)) return;

  const action = String(req.body?.action || "").toLowerCase();
  if (!["register", "login", "logout", "forgot-password", "reset-password", "google-login"].includes(action))
    return res.status(400).json({ error: "Unsupported authentication action." });

  const authLimits = { login: 8, register: 5, "forgot-password": 4, "reset-password": 6, "google-login": 8 };
  if (action !== "logout" && !(await enforceRateLimit(req, res, {
    scope: "auth-" + action,
    limit: authLimits[action] || 5, windowMs: 15 * 60 * 1000
  }))) return;

  if (action === "logout") {
    res.setHeader("Set-Cookie", clearCookieOptions());
    return res.status(200).json({ ok: true });
  }

  try {
    await connectDB();
    const email = String(req.body?.email || "").trim().toLowerCase();
    const password = String(req.body?.password || "");

    if (action === "google-login") {
      const credential = String(req.body?.credential || "");
      if (credential.length < 100 || credential.length > 8192 || !process.env.GOOGLE_CLIENT_ID)
        return res.status(503).json({ error: "Google sign-in is not configured." });
      const googleResponse = await fetch("https://oauth2.googleapis.com/tokeninfo?id_token=" + encodeURIComponent(credential), { signal: AbortSignal.timeout(8000) });
      const identity = await googleResponse.json().catch(() => ({}));
      if (!googleResponse.ok || identity.aud !== process.env.GOOGLE_CLIENT_ID ||
          !["accounts.google.com", "https://accounts.google.com"].includes(identity.iss) ||
          identity.email_verified !== "true" || !identity.sub || !isValidEmail(identity.email || ""))
        return res.status(401).json({ error: "Google identity could not be verified." });
      let user = await User.findOne({ $or: [{ googleSub: identity.sub }, { email: String(identity.email).toLowerCase() }] });
      if (user) {
        if (user.googleSub && user.googleSub !== identity.sub) return res.status(409).json({ error: "This account is linked to another Google identity." });
        user.googleSub = identity.sub; user.authProvider = "google";
        if (!user.name) user.name = String(identity.name || identity.given_name || "NoteMap learner").slice(0, 80);
        await user.save();
      } else {
        user = await User.create({ name: String(identity.name || identity.given_name || "NoteMap learner").slice(0, 80), email: String(identity.email).toLowerCase(), googleSub: identity.sub, authProvider: "google" });
      }
      issueSession(user, res);
      return res.status(200).json({ ok: true, user: publicUser(user) });
    }

    if (action === "forgot-password") {
      if (!isValidEmail(email)) return res.status(400).json({ error: "Please enter a valid email address." });
      if (!process.env.RESEND_API_KEY || !process.env.EMAIL_FROM || !process.env.APP_BASE_URL)
        return res.status(503).json({ error: "Password reset email is not configured. Add RESEND_API_KEY, EMAIL_FROM and APP_BASE_URL." });
      const user = await User.findOne({ email });
      if (user) {
        const token = crypto.randomBytes(32).toString("hex");
        const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
        user.passwordResetTokenHash = tokenHash;
        user.passwordResetExpiresAt = new Date(Date.now() + 30 * 60 * 1000);
        await user.save();
        const resetUrl = new URL("/", process.env.APP_BASE_URL);
        resetUrl.searchParams.set("resetToken", token);
        const sent = await fetch("https://api.resend.com/emails", {
          method: "POST", headers: { Authorization: "Bearer " + process.env.RESEND_API_KEY, "Content-Type": "application/json" },
          body: JSON.stringify({ from: process.env.EMAIL_FROM, to: [user.email], subject: "Reset your NoteMap AI password", text: "A password reset was requested for your NoteMap AI account. Open this link within 30 minutes: " + resetUrl.toString() + "\n\nIf you did not request this, ignore this email." }),
          signal: AbortSignal.timeout(10000)
        });
        if (!sent.ok) throw new Error("Password reset email delivery failed.");
      }
      return res.status(200).json({ ok: true, message: "If an account exists for this email, a password reset link has been sent." });
    }

    if (action === "reset-password") {
      const token = String(req.body?.token || "");
      if (!/^[a-f0-9]{64}$/i.test(token) || password.length < 8 || password.length > 128)
        return res.status(400).json({ error: "Reset token or new password is invalid." });
      const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
      const user = await User.findOne({ passwordResetTokenHash: tokenHash, passwordResetExpiresAt: { $gt: new Date() } }).select("+passwordResetTokenHash +passwordResetExpiresAt");
      if (!user) return res.status(400).json({ error: "This reset link is invalid or has expired. Request a new one." });
      user.passwordHash = await bcrypt.hash(password, 12);
      user.authProvider = user.googleSub ? "google" : "password";
      user.passwordResetTokenHash = null; user.passwordResetExpiresAt = null;
      await user.save();
      issueSession(user, res);
      return res.status(200).json({ ok: true, user: publicUser(user) });
    }

    if (!isValidEmail(email))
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
    if (!user || !user.passwordHash || !(await bcrypt.compare(password, user.passwordHash)))
      return res.status(401).json({ error: "Email or password is incorrect." });
    user = await expireUserSubscription(user.toObject());
    issueSession(user, res);
    return res.status(200).json({ ok: true, user: publicUser(user) });
  } catch (error) {
    console.error("[AUTH] Authentication request failed:", error.message);
    return res.status(503).json({ error: "Unable to complete authentication. Check server configuration and try again." });
  }
}
