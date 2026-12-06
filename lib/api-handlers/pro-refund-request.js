import { connectDB } from "../db.js";
import { PaymentOrder, RefundRequest } from "../models.js";
import { getAuthenticatedUser } from "./auth.js";
import { enforceRateLimit, enforceRequestBodySize, setApiSecurityHeaders } from "../rate-limit.js";

export default async function handler(req, res) {
  setApiSecurityHeaders(res);
  if (!["GET", "POST"].includes(req.method)) { res.setHeader("Allow", "GET, POST"); return res.status(405).json({ error: "Method not allowed." }); }
  if (req.method === "POST" && !enforceRequestBodySize(req, res, 2048)) return;
  if (!(await enforceRateLimit(req, res, { scope: "pro-refund-request", limit: req.method === "GET" ? 20 : 3, windowMs: 24 * 60 * 60 * 1000 }))) return;
  const user = await getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: "Please sign in to request a refund." });
  try {
    await connectDB();
    if (req.method === "GET") {
      const [orders, requests] = await Promise.all([
        PaymentOrder.find({ userId: user._id, $or: [{ productType: "pro" }, { productType: { $exists: false } }] }).sort({ createdAt: -1 }).limit(20).lean(),
        RefundRequest.find({ userId: user._id }).sort({ createdAt: -1 }).limit(20).lean()
      ]);
      const byOrder = new Map(requests.map(item => [String(item.paymentOrderId), { id: String(item._id), status: item.status, reason: item.reason }]));
      return res.status(200).json({ payments: orders.map(order => ({
        orderId: order.razorpayOrderId, amount: order.amount, currency: order.currency,
        status: order.status, refundStatus: order.refundStatus || "none", paidAt: order.paidAt,
        refundRequest: byOrder.get(String(order._id)) || null
      })) });
    }
    const orderId = String(req.body?.orderId || "").trim();
    const reason = String(req.body?.reason || "").trim().slice(0, 500);
    if (!/^order_[A-Za-z0-9]+$/.test(orderId) || reason.length < 5)
      return res.status(400).json({ error: "Choose a valid payment and provide a short reason." });
    const order = await PaymentOrder.findOne({ razorpayOrderId: orderId, userId: user._id, status: "paid", $or: [{ productType: "pro" }, { productType: { $exists: false } }] }).lean();
    if (!order || !order.razorpayPaymentId) return res.status(404).json({ error: "No refundable completed payment was found for this account." });
    if (order.refundStatus === "refunded" || order.status === "refunded") return res.status(409).json({ error: "This payment has already been refunded." });
    const existing = await RefundRequest.findOne({ paymentOrderId: order._id, status: { $in: ["requested", "approved", "processed"] } }).lean();
    if (existing) return res.status(409).json({ error: "A refund request already exists for this payment." });
    let request;
    try { request = await RefundRequest.create({ userId: user._id, paymentOrderId: order._id, razorpayPaymentId: order.razorpayPaymentId, reason }); }
    catch (error) { if (error?.code === 11000) return res.status(409).json({ error: "A refund request already exists for this payment." }); throw error; }
    return res.status(201).json({ ok: true, requestId: String(request._id), status: request.status, message: "Your refund request has been recorded. Refunds are reviewed and processed through the payment provider." });
  } catch (error) {
    console.error("[PRO REFUND REQUEST]", error.message);
    return res.status(503).json({ error: "Unable to create a refund request right now." });
  }
}
