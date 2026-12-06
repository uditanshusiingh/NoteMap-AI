import { connectDB } from "../db.js";
import { getAuthenticatedUser } from "./auth.js";
import { PaymentOrder } from "../models.js";
import { enforceRateLimit, enforceRequestBodySize, setApiSecurityHeaders } from "../rate-limit.js";
import { razorpayRequest } from "../razorpay.js";

const validHash = value => /^[a-f0-9]{64}$/i.test(String(value || ""));
const PDF_PRICE_PAISE = 500;

export default async function handler(req, res) {
  setApiSecurityHeaders(res);
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ error: "Method not allowed." }); }
  if (!enforceRequestBodySize(req, res, 2048)) return;
  if (!(await enforceRateLimit(req, res, { scope: "pdf-checkout", limit: 8, windowMs: 60 * 60 * 1000 }))) return;
  const user = await getAuthenticatedUser(req);
  if (!user) return res.status(401).json({ error: "Sign in before unlocking this PDF." });
  const pdfHash = String(req.body?.pdfHash || "").toLowerCase();
  if (!validHash(pdfHash)) return res.status(400).json({ error: "A valid PDF identifier is required." });
  if (!process.env.RAZORPAY_KEY_ID || !process.env.RAZORPAY_KEY_SECRET || !process.env.RAZORPAY_WEBHOOK_SECRET) return res.status(503).json({ error: "Secure PDF payments are not configured yet." });

  try {
    await connectDB();
    const existing = await PaymentOrder.findOne({ userId: user._id, productType: "pdf", pdfHash, status: "paid" }).lean();
    if (existing) return res.status(200).json({ alreadyUnlocked: true });
    const receipt = "pdf_" + String(user._id).slice(-8) + "_" + Date.now();
    const razorpayOrder = await razorpayRequest("orders", "POST", {
      amount: PDF_PRICE_PAISE, currency: "INR", receipt,
      notes: { userId: String(user._id), product: "NoteMap AI PDF Unlock", pdfHash }
    });
    await PaymentOrder.create({
      userId: user._id, razorpayOrderId: razorpayOrder.id, amount: PDF_PRICE_PAISE,
      currency: "INR", status: "created", receipt, productType: "pdf", pdfHash,
      expiresAt: new Date(Date.now() + 30 * 60 * 1000)
    });
    return res.status(200).json({
      orderId: razorpayOrder.id, amount: razorpayOrder.amount, currency: razorpayOrder.currency,
      keyId: process.env.RAZORPAY_KEY_ID, name: "NoteMap AI", description: "Unlock this PDF · ₹5",
      prefill: { name: user.name, email: user.email }
    });
  } catch (error) {
    console.error("[PDF CHECKOUT]", error.message);
    return res.status(502).json({ error: "Unable to start secure PDF checkout. Please try again." });
  }
}
