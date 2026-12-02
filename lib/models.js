import mongoose from "mongoose";

const UserSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true, maxlength: 80 },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 254, index: true },
  passwordHash: { type: String, required: true, select: false }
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
export const Note = mongoose.models.Note || mongoose.model("Note", NoteSchema);
