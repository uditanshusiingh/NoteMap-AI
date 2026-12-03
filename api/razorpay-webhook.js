import { connectDB } from "../lib/db.js";
import { PaymentOrder, WebhookEvent } from "../lib/models.js";
import { setApiSecurityHeaders } from "../lib/rate-limit.js";
import { activateProForPayment, safeEqualHex, webhookSignature } from "../lib/razorpay.js";

export const config = { api: { bodyParser: false } };

async function readRawBody(req) {
  if (Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === "string") return Buffer.from(req.body);
  const chunks = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

export default async function handler(req, res) {
  setApiSecurityHeaders(res);
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ error: "Method not allowed." }); }
  if (!process.env.RAZORPAY_WEBHOOK_SECRET) return res.status(503).json({ error: "Webhook secret is not configured." });
  try {
    const raw = await readRawBody(req);
    if (raw.length > 1024 * 1024) return res.status(413).json({ error: "Webhook payload too large." });
    const signature = String(req.headers["x-razorpay-signature"] || "");
    if (!safeEqualHex(webhookSignature(raw), signature)) return res.status(400).json({ error: "Invalid webhook signature." });
    const event = JSON.parse(raw.toString("utf8"));
    const eventId = String(req.headers["x-razorpay-event-id"] || "");
    if (!eventId) return res.status(400).json({ error: "Missing Razorpay event ID." });
    await connectDB();
    const record = await WebhookEvent.findOneAndUpdate(
      { eventId }, { $setOnInsert: { eventId, eventType: String(event.event || "unknown"), processed: false } },
      { upsert: true, new: true }
    );
    if (record.processed) return res.status(200).json({ received: true, duplicate: true });

    const payment = event.payload?.payment?.entity;
    const orderEntity = event.payload?.order?.entity;
    if (["payment.captured", "order.paid"].includes(event.event)) {
      const orderId = payment?.order_id || orderEntity?.id;
      const paymentId = payment?.id || orderEntity?.payments?.[0]?.id;
      if (orderId && paymentId) {
        let verifiedPayment = payment;
        if (!verifiedPayment || verifiedPayment.status !== "captured") {
          const local = await PaymentOrder.findOne({ razorpayOrderId: orderId }).lean();
          if (local && orderEntity?.amount_paid === local.amount && orderEntity?.currency === local.currency) {
            // order.paid is itself covered by the verified webhook signature.
            verifiedPayment = { order_id: orderId, id: paymentId, status: "captured", amount: local.amount, currency: local.currency };
          }
        }
        if (verifiedPayment) await activateProForPayment(orderId, paymentId, verifiedPayment);
      }
    } else if (event.event === "payment.failed" && payment?.order_id) {
      await PaymentOrder.updateOne({ razorpayOrderId: payment.order_id, status: "created" }, { $set: { status: "failed" } });
    } else if (event.event === "refund.processed" && payment?.id) {
      const order = await PaymentOrder.findOne({ razorpayPaymentId: payment.id });
      if (order) {
        order.status = "refunded";
        await order.save();
        const latestPaid = await PaymentOrder.findOne({ userId: order.userId, status: "paid" }).sort({ paidAt: -1 }).lean();
        if (!latestPaid) {
          const { User } = await import("../lib/models.js");
          await User.updateOne({ _id: order.userId }, { $set: { plan: "free", subscriptionStatus: "inactive", subscriptionUpdatedAt: new Date() }, $unset: { subscriptionExpiresAt: 1 } });
        }
      }
    }
    await WebhookEvent.updateOne({ _id: record._id }, { $set: { processed: true, processedAt: new Date() } });
    return res.status(200).json({ received: true });
  } catch (error) {
    console.error("[RAZORPAY WEBHOOK]", error.message);
    return res.status(500).json({ error: "Webhook processing failed. Razorpay may retry this event." });
  }
}
