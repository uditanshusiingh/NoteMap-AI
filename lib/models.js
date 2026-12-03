import mongoose from "mongoose";

const UserSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 80 },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 254, index: true },
  passwordHash: { type: String, required: true, select: false },
  plan: { type: String, enum: ["free", "pro"], default: "free", index: true },
  subscriptionStatus: { type: String, enum: ["inactive", "active", "cancelled", "past_due"], default: "inactive" },
  subscriptionUpdatedAt: { type: Date, default: null }
}, { timestamps: true });

const NoteSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  title: { type: String, required: true, maxlength: 180 },
  sourceUrl: String,
  mode: { type: String, enum: ["detailed", "revision", "interview"], default: "detailed" },
  markdown: { type: String, required: true },
  transcriptCharacters: Number
}, { timestamps: true });

export const User = mongoose.models.User || mongoose.model("User", UserSchema);
const PlanUsageSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
  feature: { type: String, enum: ["notes", "diagrams", "quizzes"], required: true },
  day: { type: String, required: true },
  count: { type: Number, default: 0 }
}, { timestamps: true });
PlanUsageSchema.index({ userId: 1, feature: 1, day: 1 }, { unique: true });

export const Note = mongoose.models.Note || mongoose.model("Note", NoteSchema);
export const PlanUsage = mongoose.models.PlanUsage || mongoose.model("PlanUsage", PlanUsageSchema);
