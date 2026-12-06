import crypto from "node:crypto";
import { connectDB } from "./db.js";
import { PaymentOrder, User, PdfUnlock } from "./models.js";

export const PRO_DURATION_DAYS = 30;

export function razorpayConfigured() {
  return Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET && process.env.RAZORPAY_WEBHOOK_SECRET && Number(process.env.RAZORPAY_PRO_AMOUNT_PAISE) > 0);
}

export function getProPrice() {
  const amount = Number(process.env.RAZORPAY_PRO_AMOUNT_PAISE);
  if (!Number.isSafeInteger(amount) || amount < 100) throw new Error("RAZORPAY_PRO_AMOUNT_PAISE must be a valid amount in paise.");
  return { amount, currency: process.env.RAZORPAY_CURRENCY || "INR" };
}

export function safeEqualHex(left, right) {
  if (!/^[a-f0-9]+$/i.test(String(left || "")) || !/^[a-f0-9]+$/i.test(String(right || ""))) return false;
  const a = Buffer.from(left, "hex"), b = Buffer.from(right, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function paymentSignature(orderId, paymentId) {
  return crypto.createHmac("sha256", process.env.RAZORPAY_KEY_SECRET).update(orderId + "|" + paymentId).digest("hex");
}

export function webhookSignature(rawBody) {
  return crypto.createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET).update(rawBody).digest("hex");
}

export async function razorpayRequest(path, method = "GET", body) {
  const auth = Buffer.from(process.env.RAZORPAY_KEY_ID + ":" + process.env.RAZORPAY_KEY_SECRET).toString("base64");
  const response = await fetch("https://api.razorpay.com/v1/" + path.replace(/^\//, ""), {
    method,
    headers: { Authorization: "Basic " + auth, "Content-Type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(12000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error?.description || "Razorpay request failed.");
    error.status = response.status;
    throw error;
  }
  return data;
}

export async function activateProForPayment(razorpayOrderId, paymentId, paymentEntity) {
  await connectDB();
  const order = await PaymentOrder.findOne({ razorpayOrderId }).lean();
  if (!order || order.status === "refunded" || order.status === "failed") return false;
  if (paymentEntity && (paymentEntity.order_id !== razorpayOrderId || paymentEntity.status !== "captured" || Number(paymentEntity.amount) !== order.amount || paymentEntity.currency !== order.currency)) return false;

  if (order.productType === "pdf") {
    if (!order.pdfHash) return false;
    await PdfUnlock.updateOne(
      { userId: order.userId, pdfHash: order.pdfHash },
      { $setOnInsert: { userId: order.userId, pdfHash: order.pdfHash, paymentOrderId: order._id, razorpayPaymentId: paymentId } },
      { upsert: true }
    );
    await PaymentOrder.updateOne(
      { _id: order._id, status: "created" },
      { $set: { status: "paid", razorpayPaymentId: paymentId, paidAt: new Date() } }
    );
    return true;
  }

  if (order.status === "paid") return true;
  const claimed = await PaymentOrder.findOneAndUpdate(
    { _id: order._id, status: "created" },
    { $set: { status: "paid", razorpayPaymentId: paymentId, paidAt: new Date() } },
    { new: true }
  );
  if (!claimed) return (await PaymentOrder.findById(order._id).lean())?.status === "paid";

  const now = new Date();
  const user = await User.findById(order.userId).select("plan subscriptionStatus subscriptionExpiresAt");
  if (!user) return false;
  const existingExpiry = user.subscriptionStatus === "active" && user.subscriptionExpiresAt && user.subscriptionExpiresAt > now
    ? user.subscriptionExpiresAt : now;
  const expiry = new Date(existingExpiry.getTime() + PRO_DURATION_DAYS * 24 * 60 * 60 * 1000);
  user.plan = "pro";
  user.subscriptionStatus = "active";
  user.subscriptionUpdatedAt = now;
  user.subscriptionExpiresAt = expiry;
  user.lastRazorpayPaymentId = paymentId;
  await user.save();
  return true;
}

export async function applyRefundForPayment(paymentId, refundId, amount, fullyRefunded = false) {
  await connectDB();
  const order = await PaymentOrder.findOne({ razorpayPaymentId: paymentId }).lean();
  if (!order) return false;
  if (order.status === "refunded") return true;
  const remainingAmount = Math.max(0, order.amount - (Number(order.refundAmount) || 0));
  const safeAmount = fullyRefunded ? remainingAmount : Math.max(0, Math.min(remainingAmount, Math.floor(Number(amount) || 0)));
  if (!safeAmount) return false;
  const updated = await PaymentOrder.findOneAndUpdate(
    { _id: order._id, refundIds: { $ne: String(refundId || "refund-" + paymentId) } },
    {
      ...(fullyRefunded ? { $set: { refundAmount: order.amount } } : { $inc: { refundAmount: safeAmount } }),
      $addToSet: { refundIds: String(refundId || "refund-" + paymentId) }
    },
    { new: true }
  );
  if (!updated) return true;
  const isFullyRefunded = fullyRefunded || updated.refundAmount >= order.amount;
  await PaymentOrder.updateOne({ _id: order._id }, {
    $set: {
      refundStatus: isFullyRefunded ? "refunded" : "partial",
      ...(isFullyRefunded ? { status: "refunded", refundedAt: new Date() } : {})
    }
  });
  if (isFullyRefunded && order.productType === "pdf") {
    await PdfUnlock.deleteOne({ userId: order.userId, pdfHash: order.pdfHash, paymentOrderId: order._id });
    return true;
  }
  if (isFullyRefunded) {
    const paidOrders = await PaymentOrder.find({ userId: order.userId, status: "paid", $or: [{ productType: "pro" }, { productType: { $exists: false } }] }).sort({ paidAt: 1, createdAt: 1 }).lean();
    let expiry = null;
    for (const paid of paidOrders) {
      const paidAt = new Date(paid.paidAt || paid.createdAt || Date.now());
      const start = expiry && expiry > paidAt ? expiry : paidAt;
      expiry = new Date(start.getTime() + PRO_DURATION_DAYS * 24 * 60 * 60 * 1000);
    }
    const now = new Date();
    await User.updateOne({ _id: order.userId }, expiry && expiry > now
      ? { $set: { plan: "pro", subscriptionStatus: "active", subscriptionExpiresAt: expiry, subscriptionUpdatedAt: now } }
      : { $set: { plan: "free", subscriptionStatus: "inactive", subscriptionExpiresAt: null, subscriptionUpdatedAt: now } });
  }
  return true;
}

export async function expireUserSubscription(user) {
  if (!user || user.plan !== "pro") return user;
  const now = new Date();
  const hasActiveExpiry = user.subscriptionStatus === "active" &&
    user.subscriptionExpiresAt && new Date(user.subscriptionExpiresAt).getTime() > now.getTime();
  if (hasActiveExpiry) return user;

  const filter = user.subscriptionStatus === "active"
    ? {
        _id: user._id,
        plan: "pro",
        subscriptionStatus: "active",
        $or: [
          { subscriptionExpiresAt: { $exists: false } },
          { subscriptionExpiresAt: null },
          { subscriptionExpiresAt: { $lte: now } }
        ]
      }
    : { _id: user._id, plan: "pro", subscriptionStatus: { $ne: "active" } };

  await User.updateOne(filter, {
    $set: { plan: "free", subscriptionStatus: "inactive", subscriptionUpdatedAt: now },
    $unset: { subscriptionExpiresAt: 1 }
  });
  return User.findById(user._id).select("name email createdAt plan subscriptionStatus subscriptionExpiresAt").lean();
}
