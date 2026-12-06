import { connectDB } from "../db.js";
import { getAuthenticatedUser } from "./auth.js";
import { PaymentOrder } from "../models.js";
import { enforceRateLimit, enforceRequestBodySize, setApiSecurityHeaders } from "../rate-limit.js";
import { activateProForPayment, paymentSignature, razorpayRequest, safeEqualHex } from "../razorpay.js";

export default async function handler(req, res) {
  setApiSecurityHeaders(res);
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ error: "Method not allowed." }); }
  if (!enforceRequestBodySize(req, res, 2048)) return;
  if (!(await enforceRateLimit(req, res, { scope: "pdf-verify", limit: 10, windowMs: 15 * 60 * 1000 }))) return;
  if (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET) return res.status(503).json({ error: "Razorpay is not configured." });
  const user = await getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: "Sign in to verify this payment." });
  const orderId = String(req.body?.razorpay_order_id || "");
  const paymentId = String(req.body?.razorpay_payment_id || "");
  const signature = String(req.body?.razorpay_signature || "");
  if (!/^order_[A-Za-z0-9]+$/.test(orderId) || !/^pay_[A-Za-z0-9]+$/.test(paymentId) || !safeEqualHex(paymentSignature(orderId, paymentId), signature)) {
    return res.status(400).json({ error: "Payment signature verification failed." });
  }
  try {
    await connectDB();
    const order = await PaymentOrder.findOne({ razorpayOrderId: orderId, userId: user._id, productType: "pdf" }).lean();
    if (!order) return res.status(404).json({ error: "This PDF payment does not belong to your account." });
    if (order.status === "paid") return res.status(200).json({ ok: true, activated: true });
    if (order.status !== "created") return res.status(409).json({ error: "This payment order is no longer available." });
    const payment = await razorpayRequest("payments/" + paymentId);
    if (payment.order_id !== orderId || payment.status !== "captured" || Number(payment.amount) !== order.amount || payment.currency !== order.currency) {
      return res.status(409).json({ error: "Payment is not captured or does not match this PDF order." });
    }
    const activated = await activateProForPayment(orderId, paymentId, payment);
    if (!activated) return res.status(409).json({ error: "Payment was received but PDF access could not be applied. Please contact support." });
    return res.status(200).json({ ok: true, activated: true });
  } catch (error) {
    console.error("[PDF VERIFY]", error.message);
    return res.status(502).json({ error: "Could not verify payment with Razorpay. Refresh your account shortly." });
  }
}
