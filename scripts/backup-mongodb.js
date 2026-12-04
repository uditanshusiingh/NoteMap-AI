import { randomBytes, createCipheriv } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import mongoose from "mongoose";
import { connectDB } from "../lib/db.js";
import { User, Note, PlanUsage, PaymentOrder, RefundRequest, WebhookEvent, WorkspaceData } from "../lib/models.js";

const MODELS = [User, Note, PlanUsage, PaymentOrder, RefundRequest, WebhookEvent, WorkspaceData];
const OUTPUT = process.env.BACKUP_OUTPUT || "artifacts/notemap-mongodb-backup.enc";

function encode(value) {
  if (value instanceof mongoose.Types.ObjectId) return { __notemapType: "ObjectId", value: value.toHexString() };
  if (value instanceof Date) return { __notemapType: "Date", value: value.toISOString() };
  if (Buffer.isBuffer(value)) return { __notemapType: "Buffer", value: value.toString("base64") };
  if (Array.isArray(value)) return value.map(encode);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, encode(item)]));
  }
  return value;
}

async function main() {
  const keyHex = process.env.BACKUP_ENCRYPTION_KEY || "";
  if (!/^[a-f0-9]{64}$/i.test(keyHex)) throw new Error("BACKUP_ENCRYPTION_KEY must be a 64-character hex-encoded 256-bit key.");
  await connectDB();

  const collections = {};
  for (const Model of MODELS) {
    const name = Model.collection.collectionName;
    const query = Model === User ? Model.find({}).select("+passwordHash +passwordResetTokenHash +passwordResetExpiresAt") : Model.find({});
    const documents = await query.lean();
    collections[name] = documents.map(encode);
    console.log("[BACKUP] Exported " + documents.length + " records from " + name);
  }

  const payload = Buffer.from(JSON.stringify({
    format: "notemap-mongodb-backup",
    version: 1,
    createdAt: new Date().toISOString(),
    collections
  }), "utf8");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(keyHex, "hex"), iv);
  const encrypted = Buffer.concat([cipher.update(payload), cipher.final()]);
  const tag = cipher.getAuthTag();
  const output = Buffer.concat([Buffer.from("NMAPBK01"), iv, tag, encrypted]);

  await mkdir(path.dirname(OUTPUT), { recursive: true });
  await writeFile(OUTPUT, output, { mode: 0o600 });
  console.log("[BACKUP] Encrypted backup written to " + OUTPUT + " (" + output.length + " bytes).");
  await mongoose.disconnect();
}

main().catch(async error => {
  console.error("[BACKUP] Failed:", error.message);
  await mongoose.disconnect().catch(() => {});
  process.exitCode = 1;
});
