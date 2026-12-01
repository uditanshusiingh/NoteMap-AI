import mongoose from "mongoose";

const UserSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 80 },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  passwordHash: { type: String, required: true }
}, { timestamps: true });

const NoteSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, index: true },
  title: { type: String, required: true, maxlength: 180 },
  sourceUrl: String,
  mode: { type: String, enum: ["detailed", "revision", "interview"], default: "detailed" },
  markdown: { type: String, required: true },
  transcriptCharacters: Number
}, { timestamps: true });

const MediaJobSchema = new mongoose.Schema({
  jobId: { type: String, required: true, unique: true, index: true },
  status: { type: String, enum: ["awaiting-upload", "queued", "processing", "completed", "failed"], default: "awaiting-upload", index: true },
  stage: { type: String, default: "upload" },
  progressPercent: { type: Number, default: 0 },
  framesProcessed: { type: Number, default: 0 },
  totalFrames: { type: Number, default: 0 },
  durationSeconds: Number,
  bucket: { type: String, required: true },
  object: { type: String, required: true },
  fileName: String,
  contentType: { type: String, required: true },
  expectedBytes: { type: Number, required: true },
  language: { type: String, default: "" },
  outputObject: String,
  transcriptCharacters: Number,
  ocrCharacters: Number,
  error: String,
  attempts: { type: Number, default: 0 },
  leaseUntil: Date,
  startedAt: Date,
  completedAt: Date
}, { timestamps: true });

MediaJobSchema.index({ status: 1, createdAt: 1 });
MediaJobSchema.index({ status: 1, leaseUntil: 1 });
MediaJobSchema.index({ createdAt: 1 }, { expireAfterSeconds: 60 * 60 * 24 * 14 });

export const User = mongoose.models.User || mongoose.model("User", UserSchema);
export const Note = mongoose.models.Note || mongoose.model("Note", NoteSchema);
export const MediaJob = mongoose.models.MediaJob || mongoose.model("MediaJob", MediaJobSchema);
