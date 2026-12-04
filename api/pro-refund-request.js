import { connectDB } from "../lib/db.js";
import { PaymentOrder, RefundRequest } from "../lib/models.js";
import { getAuthenticatedUser } from "./auth.js";
import { enforceRateLimit, enforceRequestBodySize, setApiSecurityHeaders } from "../lib/rate-limit.js";

export default async function handler(req, res) {
  setApiSecurityHeaders(res);
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ error: "Method not allowed." }); }
  if (!enforceRequestBodySize(req, res, 2048)) return;
  if (!(await enforceRateLimit(req, res, { scope: "pro-refund-request", limit: 3, windowMs: 24 * 60 * 60 * 1000 }))) return;
  const user = await getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: "Please sign in to request a refund." });
  const orderId = String(req.body?.orderId || "").trim();
  const reason = String(req.body?.reason || "").trim().slice(0, 500);
  if (!/^order_[A-Za-z0-9]+$/.test(orderId) || reason.length < 5)
    return res.status(400).json({ error: "Choose a valid payment and provide a short reason." });
  try {
    await connectDB();
    const order = await PaymentOrder.findOne({ razorpayOrderId: orderId, userId: user._id, status: "paid" }).lean();
    if (!order || !order.razorpayPaymentId) return res.status(404).json({ error: "No refundable completed payment was found for this account." });
    if (order.refundStatus === "refunded" || order.status === "refunded") return res.status(409).json({ error: "This payment has already been refunded." });
    const existing = await RefundRequest.findOne({ paymentOrderId: order._id, status: { $in: ["requested", "approved", "processed"] } }).lean();
    if (existing) return res.status(409).json({ error: "A refund request already exists for this payment." });
    const request = await RefundRequest.create({ userId: user._id, paymentOrderId: order._id, razorpayPaymentId: order.razorpayPaymentId, reason });
    return res.status(201).json({ ok: true, requestId: String(request._id), status: request.status, message: "Your refund request has been recorded. Refunds are reviewed and processed through the payment provider." });
  } catch (error) {
    console.error("[PRO REFUND REQUEST]", error.message);
    return res.status(503).json({ error: "Unable to create a refund request right now." });
  }
}
