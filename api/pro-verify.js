import { connectDB } from "../lib/db.js";
import { getAuthenticatedUser } from "./auth.js";
import { PaymentOrder } from "../lib/models.js";
import { enforceRateLimit, enforceRequestBodySize, setApiSecurityHeaders } from "../lib/rate-limit.js";
import { activateProForPayment, paymentSignature, razorpayRequest, safeEqualHex } from "../lib/razorpay.js";

export default async function handler(req, res) {
  setApiSecurityHeaders(res);
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ error: "Method not allowed." }); }
  if (!enforceRequestBodySize(req, res, 2048)) return;
  if (!(await enforceRateLimit(req, res, { scope: "pro-verify", limit: 8, windowMs: 15 *  60 * 1000 }))) return;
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
    if (order.status !== "created" || order.expiresAt <= new Date()) return res.status(409).json({ error: "This checkout session has expired. Please start again." });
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
