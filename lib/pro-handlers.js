import { connectDB } from "./db.js";
import { getAuthenticatedUser } from "./api-handlers/auth.js";
import { PaymentOrder } from "./models.js";
import { enforceRateLimit, enforceRequestBodySize, setApiSecurityHeaders } from "./rate-limit.js";
import {
  activateProForPayment,
  getProPrice,
  paymentSignature,
  razorpayConfigured,
  razorpayRequest,
  safeEqualHex
} from "./razorpay.js";

export async function checkoutHandler(req, res) {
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

export async function verifyHandler(req, res) {
  setApiSecurityHeaders(res);
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ error: "Method not allowed." }); }
  if (!enforceRequestBodySize(req, res, 2048)) return;
  if (!(await enforceRateLimit(req, res, { scope: "pro-verify", limit: 8, windowMs: 15 * 60 * 1000 }))) return;
  if (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET) return res.status(503).json({ error: "Razorpay is not configured." });
  const user = await getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: "Please sign in to verify this payment." });

  const orderId = String(req.body?.razorpay_order_id || "");
  const paymentId = String(req.body?.razorpay_payment_id || "");
  const signature = String(req.body?.razorpay_signature || "");
  if (!/^order_[A-Za-z0-9]+$/.test(orderId) || !/^pay_[A-Za-z0-9]+$/.test(paymentId) || !safeEqualHex(paymentSignature(orderId, paymentId), signature)) {
    return res.status(400).json({ error: "Payment signature verification failed." });
  }

  try {
    await connectDB();
    const order = await PaymentOrder.findOne({ razorpayOrderId: orderId, userId: user._id }).lean();
    if (!order) return res.status(404).json({ error: "This payment order does not belong to your account." });
    if (order.status === "paid") return res.status(200).json({ ok: true, activated: true });
    if (order.status !== "created") return res.status(409).json({ error: "This payment order is no longer available." });
    const payment = await razorpayRequest("payments/" + paymentId);
    if (payment.order_id !== orderId || payment.status !== "captured" || Number(payment.amount) !== order.amount || payment.currency !== order.currency) {
      return res.status(409).json({ error: "Payment is not captured or does not match this order." });
    }
    const activated = await activateProForPayment(orderId, paymentId, payment);
    if (!activated) return res.status(409).json({ error: "Payment was received but could not be applied. Contact support with payment ID " + paymentId + "." });
    return res.status(200).json({ ok: true, activated: true, paymentId });
  } catch (error) {
    console.error("[PRO VERIFY]", error.message);
    return res.status(502).json({ error: "Could not verify payment with Razorpay. Please refresh your account shortly." });
  }
}
