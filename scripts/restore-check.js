import { createDecipheriv } from "node:crypto";
import { readFile } from "node:fs/promises";
import mongoose from "mongoose";
import { connectDB } from "../lib/db.js";
import { User, Note, PlanUsage, PaymentOrder, RefundRequest, WebhookEvent, WorkspaceData } from "../lib/models.js";

const MODELS = [User, Note, PlanUsage, PaymentOrder, RefundRequest, WebhookEvent, WorkspaceData];
const INPUT = process.env.BACKUP_INPUT || "artifacts/notemap-mongodb-backup.enc";

function decode(value) {
  if (Array.isArray(value)) return value.map(decode);
  if (value && typeof value === "object") {
    if (value.__notemapType === "ObjectId") return new mongoose.Types.ObjectId(value.value);
    if (value.__notemapType === "Date") return new Date(value.value);
    if (value.__notemapType === "Buffer") return Buffer.from(value.value, "base64");
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, decode(item)]));
  }
  return value;
}

function databaseName(uri) {
  const parsed = new URL(uri);
  return parsed.pathname.replace(/^\//, "").split("?")[0];
}

async function main() {
  const sourceUri = process.env.MONGODB_URI || "";
  const targetUri = process.env.RESTORE_TEST_MONGODB_URI || "";
  const keyHex = process.env.BACKUP_ENCRYPTION_KEY || "";
  if (!sourceUri || !targetUri) throw new Error("MONGODB_URI and RESTORE_TEST_MONGODB_URI are required.");
  if (sourceUri === targetUri || databaseName(sourceUri) === databaseName(targetUri))
    throw new Error("Restore target must be a separate database from production.");
  if (!/(restore|staging|test)/i.test(databaseName(targetUri)))
    throw new Error("Restore target database name must contain restore, staging, or test.");
  if (!/^[a-f0-9]{64}$/i.test(keyHex)) throw new Error("BACKUP_ENCRYPTION_KEY must be a 64-character hex-encoded key.");

  const file = await readFile(INPUT);
  if (file.length < 36 || file.subarray(0, 8).toString("ascii") !== "NMAPBK01")
    throw new Error("Backup file has an invalid header.");
  const iv = file.subarray(8, 20);
  const tag = file.subarray(20, 36);
  const decipher = createDecipheriv("aes-256-gcm", Buffer.from(keyHex, "hex"), iv);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(file.subarray(36)), decipher.final()]);
  const backup = JSON.parse(plain.toString("utf8"));
  if (backup.format !== "notemap-mongodb-backup" || backup.version !== 1)
    throw new Error("Unsupported backup format.");

  await connectDB();
  const target = await mongoose.createConnection(targetUri, { serverSelectionTimeoutMS: 15000 }).asPromise();
  try {
    const counts = {};
    for (const Model of MODELS) {
      const name = Model.collection.collectionName;
      const docs = (backup.collections?.[name] || []).map(decode);
      const TargetModel = target.model(Model.modelName, Model.schema, name);
      await TargetModel.init();
      await TargetModel.collection.deleteMany({});
      if (docs.length) await TargetModel.collection.insertMany(docs, { ordered: true });
      const actual = await TargetModel.countDocuments({});
      if (actual !== docs.length) throw new Error("Restore count mismatch for " + name + ".");
      counts[name] = actual;
      console.log("[RESTORE TEST] Verified " + actual + " records in " + name);
    }

    const userIds = new Set((await target.collection("users").find({}, { projection: { _id: 1 } }).toArray()).map(user => String(user._id)));
    for (const name of ["notes", "planusages", "paymentorders", "refundrequests", "workspacedatas"]) {
      const records = await target.collection(name).find({ userId: { $exists: true } }, { projection: { userId: 1 } }).toArray();
      for (const record of records) {
        if (!userIds.has(String(record.userId))) throw new Error("Ownership integrity check failed in " + name + ".");
      }
    }
    console.log("[RESTORE TEST] Ownership references verified. Counts:", JSON.stringify(counts));
  } finally {
    await target.close();
    await mongoose.disconnect();
  }
}

main().catch(async error => {
  console.error("[RESTORE TEST] Failed:", error.message);
  await mongoose.disconnect().catch(() => {});
  process.exitCode = 1;
});
