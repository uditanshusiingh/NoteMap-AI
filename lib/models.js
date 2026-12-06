import mongoose from "mongoose";

const UserSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 80 },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 254, index: true },
  passwordHash: { type: String, required: false, select: false },
  authProvider: { type: String, enum: ["password", "google"], default: "password" },
  googleSub: { type: String, default: undefined, unique: true, sparse: true },
  passwordResetTokenHash: { type: String, default: null, select: false },
  passwordResetExpiresAt: { type: Date, default: null, select: false },
  plan: { type: String, enum: ["free", "pro"], default: "free", index: true },
  subscriptionStatus: { type: String, enum: ["inactive", "active", "cancelled", "past_due"], default: "inactive" },
  subscriptionUpdatedAt: { type: Date, default: null },
  subscriptionExpiresAt: { type: Date, default: null, index: true },
  lastRazorpayPaymentId: { type: String, default: null },
  activeMediaJobs: { type: Number, default: 0, min: 0 },
  freePdfClaimedAt: { type: Date, default: null },
  freePdfHash: { type: String, default: null }
}, { timestamps: true });
const NoteSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  title: { type: String, required: true, maxlength: 180 }, sourceUrl: String,
  mode: { type: String, enum: ["detailed", "revision", "interview"], default: "detailed" },
  markdown: { type: String, required: true }, transcriptCharacters: Number
}, { timestamps: true });
export const User = mongoose.models.User || mongoose.model("User", UserSchema);
const PlanUsageSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  feature: { type: String, enum: ["notes", "diagrams", "quizzes", "flashcards", "mediaTranscriptions"], required: true },
  day: { type: String, required: true }, count: { type: Number, default: 0 }
}, { timestamps: true });
PlanUsageSchema.index({ userId: 1, feature: 1, day: 1 }, { unique: true });
export const Note = mongoose.models.Note || mongoose.model("Note", NoteSchema);

const WorkspaceDataSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, unique: true, index: true },
  notes: { type: [mongoose.Schema.Types.Mixed], default: [] },
  collections: { type: [mongoose.Schema.Types.Mixed], default: [] },
  studyPlans: { type: [mongoose.Schema.Types.Mixed], default: [] },
  quizAttempts: { type: [mongoose.Schema.Types.Mixed], default: [] },
  flashcards: { type: [mongoose.Schema.Types.Mixed], default: [] },
  bookmarks: { type: [mongoose.Schema.Types.Mixed], default: [] },
  knowledgeGraph: { type: [mongoose.Schema.Types.Mixed], default: [] },
  pomodoroSessions: { type: [mongoose.Schema.Types.Mixed], default: [] },
  calendarEvents: { type: [mongoose.Schema.Types.Mixed], default: [] },
  studyEvents: { type: [mongoose.Schema.Types.Mixed], default: [] },
  recycleBin: { type: [mongoose.Schema.Types.Mixed], default: [] },
  templates: { type: [mongoose.Schema.Types.Mixed], default: [] },
  settings: { type: mongoose.Schema.Types.Mixed, default: {} },
  dailyGoal: { type: Number, default: 60, min: 1, max: 1440 },
  revision: { type: Number, default: 0, min: 0 },
  notifications: { type: [mongoose.Schema.Types.Mixed], default: [] }
}, { timestamps: true, minimize: false, optimisticConcurrency: true });
export const WorkspaceData = mongoose.models.WorkspaceData || mongoose.model("WorkspaceData", WorkspaceDataSchema);
export const PlanUsage = mongoose.models.PlanUsage || mongoose.model("PlanUsage", PlanUsageSchema);

const PaymentOrderSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  razorpayOrderId: { type: String, required: true, unique: true, index: true },
  razorpayPaymentId: { type: String, default: null, index: true },
  amount: { type: Number, required: true }, currency: { type: String, required: true, default: "INR" },
  receipt: { type: String, required: true },
  status: { type: String, enum: ["created", "paid", "failed", "refunded"], default: "created", index: true },
  refundAmount: { type: Number, default: 0 }, refundStatus: { type: String, enum: ["none", "pending", "partial", "refunded"], default: "none" },
  refundIds: { type: [String], default: [] }, refundedAt: { type: Date, default: null },
  productType: { type: String, enum: ["pro", "pdf"], default: "pro", index: true },
  pdfHash: { type: String, default: null, index: true },
  expiresAt: { type: Date, required: true }, paidAt: { type: Date, default: null }
}, { timestamps: true });
PaymentOrderSchema.index({ userId: 1, status: 1, paidAt: -1 });
const WebhookEventSchema = new mongoose.Schema({
  eventId: { type: String, required: true, unique: true },
  eventType: { type: String, required: true }, processed: { type: Boolean, default: false },
  processedAt: { type: Date, default: null }
}, { timestamps: true });
export const PaymentOrder = mongoose.models.PaymentOrder || mongoose.model("PaymentOrder", PaymentOrderSchema);
export const WebhookEvent = mongoose.models.WebhookEvent || mongoose.model("WebhookEvent", WebhookEventSchema);

const RefundRequestSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  paymentOrderId: { type: mongoose.Schema.Types.ObjectId, ref: "PaymentOrder", required: true, unique: true, index: true },
  razorpayPaymentId: { type: String, required: true },
  reason: { type: String, required: true, maxlength: 500 },
  status: { type: String, enum: ["requested", "approved", "rejected", "processed"], default: "requested", index: true }
}, { timestamps: true });
RefundRequestSchema.index({ userId: 1, paymentOrderId: 1, status: 1 });
export const RefundRequest = mongoose.models.RefundRequest || mongoose.model("RefundRequest", RefundRequestSchema);


const MediaJobSchema = new mongoose.Schema({
  jobId: { type: String, required: true, unique: true, index: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  kind: { type: String, enum: ["youtube-transcript"], default: "youtube-transcript" },
  sourceUrl: { type: String, required: true, maxlength: 2048 },
  status: { type: String, enum: ["queued", "processing", "completed", "failed"], default: "queued", index: true },
  stage: { type: String, default: "Queued" },
  progressPercent: { type: Number, default: 0, min: 0, max: 100 },
  transcript: { type: String, default: "", select: false },
  error: { type: String, default: "" },
  attempts: { type: Number, default: 0 },
  workerId: { type: String, default: "" },
  lockedAt: { type: Date, default: null },
  activeSlotReleased: { type: Boolean, default: false },
  expiresAt: { type: Date, required: true }
}, { timestamps: true });
MediaJobSchema.index({ status: 1, createdAt: 1 });
MediaJobSchema.index({ userId: 1, createdAt: -1 });
MediaJobSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
export const MediaJob = mongoose.models.MediaJob || mongoose.model("MediaJob", MediaJobSchema);


const PdfUnlockSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  pdfHash: { type: String, required: true },
  paymentOrderId: { type: mongoose.Schema.Types.ObjectId, ref: "PaymentOrder", required: true },
  razorpayPaymentId: { type: String, required: true, unique: true },
  unlockedAt: { type: Date, default: Date.now }
}, { timestamps: true });
PdfUnlockSchema.index({ userId: 1, pdfHash: 1 }, { unique: true });
export const PdfUnlock = mongoose.models.PdfUnlock || mongoose.model("PdfUnlock", PdfUnlockSchema);
