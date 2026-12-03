import { connectDB } from "../lib/db.js";
import { getAuthenticatedUser } from "./auth.js";
import { PaymentOrder } from "../lib/models.js";
import { enforceRateLimit, enforceRequestBodySize, setApiSecurityHeaders } from "../lib/rate-limit.js";
import { getProPrice, razorpayConfigured, razorpayRequest } from "../lib/razorpay.js";

export default async function handler(req, res) {
  setApiSecurityHeaders(res);
  if (req.method === "GET") {
    try {
      if (!razorpayConfigured()) return res.status(503).json({ enabled: false, error: "Pro checkout is not configured yet." });
      const { amount, currency } = getProPrice();
      return res.status(200).json({ enabled: true, amount, currency, durationDays: 30, keyId: process.env.RAZORPAY_KEY_ID });
    } catch (error) { return res.status(503).json({ enabled: false, error: error.message }); }
  }
  if (req.method !== "POST") { res.setHeader("Allow", "GET, POST"); return res.status(405).json({ error: "Method not allowed." }); }
  if (!enforceRequestBodySize(req, res, 1024)) return;
  if (!(await enforceRateLimit(req, res, { scope: "pro-checkout", limit: 4, windowMs: 60 * 60 * 1000 }))) return;
  const user = await getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: "Please sign in before upgrading to Pro." });
  if (!razorpayConfigured()) return res.status(503).json({ error: "Razorpay is not configured. Add the required Vercel environment variables." });

  try {
    await connectDB();
    const { amount, currency } = getProPrice();
    const receipt = "nm_" + String(user._id).slice(-8) + "_" + Date.now();
    const razorpayOrder = await razorpayRequest("orders", "POST", {
      amount, currency, receipt,
      notes: { userId: String(user._id), product: "NoteMap AI Pro", durationDays: "30" }
    });
    await PaymentOrder.create({
      userId: user._id, razorpayOrderId: razorpayOrder.id,
      amount, currency, status: "created", receipt,
      expiresAt: new Date(Date.now() + 30 * 60 * 1000)
    });
    return res.status(200).json({
      orderId: razorpayOrder.id, amount: razorpayOrder.amount,
      currency: razorpayOrder.currency, keyId: process.env.RAZORPAY_KEY_ID,
      name: "NoteMap AI", description: "NoteMap AI Pro · 30 days",
      prefill: { name: user.name, email: user.email }
    });
  } catch (error) {
    console.error("[PRO CHECKOUT]", error.message);
    return res.status(502).json({ error: "Unable to start secure checkout. Please try again." });
  }
}
