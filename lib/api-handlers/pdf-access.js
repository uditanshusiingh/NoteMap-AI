import { connectDB } from "../db.js";
import { getAuthenticatedUser } from "./auth.js";
import { PdfUnlock, User } from "../models.js";
import { enforceRateLimit, enforceRequestBodySize, setApiSecurityHeaders } from "../rate-limit.js";

const validHash = value => /^[a-f0-9]{64}$/i.test(String(value || ""));

export default async function handler(req, res) {
  setApiSecurityHeaders(res);
  if (!["GET", "POST"].includes(req.method)) { res.setHeader("Allow", "GET, POST"); return res.status(405).json({ error: "Method not allowed." }); }
  if (req.method === "POST" && !enforceRequestBodySize(req, res, 1024)) return;
  if (!(await enforceRateLimit(req, res, { scope: "pdf-access", limit: 30, windowMs: 15 * 60 * 1000 }))) return;
  const user = await getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: "Sign in to access PDF downloads." });
  const pdfHash = String(req.method === "GET" ? req.query?.pdfHash : req.body?.pdfHash || "").toLowerCase();
  if (!validHash(pdfHash)) return res.status(400).json({ error: "A valid PDF identifier is required." });

  try {
    await connectDB();
    const currentUser = await User.findById(user._id).select("plan subscriptionStatus subscriptionExpiresAt freePdfClaimedAt freePdfHash").lean();
    const isPro = currentUser?.plan === "pro" && currentUser?.subscriptionStatus === "active" && currentUser?.subscriptionExpiresAt && new Date(currentUser.subscriptionExpiresAt) > new Date();
    if (isPro) return res.status(200).json({ allowed: true, reason: "pro", freePdfUsed: Boolean(currentUser.freePdfClaimedAt) });

    const purchased = await PdfUnlock.exists({ userId: user._id, pdfHash });
    if (purchased || currentUser.freePdfHash === pdfHash) return res.status(200).json({ allowed: true, reason: purchased ? "purchased" : "free", freePdfUsed: Boolean(currentUser.freePdfClaimedAt) });

    if (req.method === "GET") return res.status(200).json({ allowed: false, freePdfUsed: Boolean(currentUser.freePdfClaimedAt), price: 500 });

    const claimed = await User.findOneAndUpdate(
      { _id: user._id, $or: [{ freePdfClaimedAt: null }, { freePdfClaimedAt: { $exists: false } }] },
      { $set: { freePdfClaimedAt: new Date(), freePdfHash: pdfHash } },
      { new: true }
    ).select("_id freePdfClaimedAt freePdfHash").lean();

    if (claimed) return res.status(200).json({ allowed: true, reason: "free", freePdfUsed: true });
    const refreshed = await User.findById(user._id).select("freePdfHash freePdfClaimedAt").lean();
    if (refreshed?.freePdfHash === pdfHash) return res.status(200).json({ allowed: true, reason: "free", freePdfUsed: true });
    return res.status(200).json({ allowed: false, freePdfUsed: true, price: 500 });
  } catch (error) {
    console.error("[PDF ACCESS]", error.message);
    return res.status(500).json({ error: "Could not verify PDF access. Please try again." });
  }
}
