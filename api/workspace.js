import { connectDB } from "../lib/db.js";
import { WorkspaceData } from "../lib/models.js";
import { getAuthenticatedUser } from "./auth.js";
import { enforceRateLimit, enforceRequestBodySize, setApiSecurityHeaders } from "../lib/rate-limit.js";

export const config = { api: { bodyParser: { sizeLimit: "4mb" } } };

const ARRAY_FIELDS = [
  "notes", "collections", "studyPlans", "quizAttempts", "notifications",
  "flashcards", "bookmarks", "knowledgeGraph", "pomodoroSessions",
  "calendarEvents", "studyEvents", "recycleBin", "templates"
];
const MAX_ITEMS = {
  notes: 500, collections: 200, studyPlans: 200, quizAttempts: 1000, notifications: 500,
  flashcards: 5000, bookmarks: 2000, knowledgeGraph: 3000, pomodoroSessions: 5000,
  calendarEvents: 2000, studyEvents: 10000, recycleBin: 2000, templates: 500
};
function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}
function validateSnapshot(input) {
  if (!isPlainObject(input)) return { error: "Workspace payload must be an object." };
  const result = {};
  for (const field of ARRAY_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(input, field)) continue;
    const value = input[field];
    if (!Array.isArray(value) || value.length > MAX_ITEMS[field])
      return { error: field + " must be an array with at most " + MAX_ITEMS[field] + " items." };
    if (value.some(item => !isPlainObject(item)))
      return { error: field + " contains an invalid record." };
    result[field] = value;
  }
  const settings = input.settings ?? {};
  if (!isPlainObject(settings)) return { error: "Workspace settings must be an object." };
  result.settings = settings;
  const dailyGoal = input.dailyGoal ?? 60;
  if (!Number.isInteger(dailyGoal) || dailyGoal < 1 || dailyGoal > 1440)
    return { error: "Daily study goal must be between 1 and 1440 minutes." };
  result.dailyGoal = dailyGoal;
  if (Buffer.byteLength(JSON.stringify(result), "utf8") > 3_500_000)
    return { error: "Workspace data is too large to sync in one request." };
  return { value: result };
}
function mergeById(cloud = [], local = []) {
  const merged = new Map();
  for (const item of cloud) if (item && item.id != null) merged.set(String(item.id), item);
  for (const item of local) if (item && item.id != null) {
    const key = String(item.id);
    const current = merged.get(key);
    if (!current) merged.set(key, item);
    else {
      const cloudUpdated = Date.parse(current.updatedAt || current.modifiedAt || "") || 0;
      const localUpdated = Date.parse(item.updatedAt || item.modifiedAt || "") || 0;
      if (localUpdated > cloudUpdated) merged.set(key, { ...current, ...item });
    }
  }
  const noId = [...cloud, ...local].filter(item => item && item.id == null);
  return [...merged.values(), ...noId].slice(-10000);
}
function publicSnapshot(doc) {
  const snapshot = {};
  for (const field of ARRAY_FIELDS) snapshot[field] = doc?.[field] || [];
  return { ...snapshot, settings: doc?.settings || {}, dailyGoal: doc?.dailyGoal || 60, revision: Number(doc?.revision) || 0, updatedAt: doc?.updatedAt || null };
}
export default async function handler(req, res) {
  setApiSecurityHeaders(res);
  res.setHeader("Vary", "Cookie");
  if (!["GET", "POST"].includes(req.method)) {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "Method not allowed." });
  }
  if (req.method === "POST" && !enforceRequestBodySize(req, res, 3_900_000)) return;
  if (!(await enforceRateLimit(req, res, { scope: "workspace-sync", limit: 30, windowMs: 60_000 }))) return;
  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return res.status(401).json({ error: "Please log in to sync your workspace." });
    await connectDB();
    if (req.method === "GET") {
      const doc = await WorkspaceData.findOne({ userId: user._id }).lean();
      return res.status(200).json({ workspace: publicSnapshot(doc) });
    }
    const checked = validateSnapshot(req.body?.workspace);
    if (checked.error) return res.status(400).json({ error: checked.error });
    const incoming = checked.value;
    if (req.body?.action === "migrate") {
      const existing = await WorkspaceData.findOne({ userId: user._id }).lean();
      const merged = {};
      for (const field of ARRAY_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(incoming, field))
          merged[field] = mergeById(existing?.[field], incoming[field]);
      }
      if (Object.prototype.hasOwnProperty.call(incoming, "settings"))
        merged.settings = { ...incoming.settings, ...(existing?.settings || {}) };
      if (Object.prototype.hasOwnProperty.call(incoming, "dailyGoal"))
        merged.dailyGoal = existing?.dailyGoal ?? incoming.dailyGoal;
      merged.revision = Number(existing?.revision || 0) + 1;
      const doc = await WorkspaceData.findOneAndUpdate(
        { userId: user._id }, { $set: merged, $setOnInsert: { userId: user._id }, $inc: { __v: 1 } },
        { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true }
      ).lean();
      return res.status(200).json({ workspace: publicSnapshot(doc), migrated: true });
    }
    const baseRevision = Number(req.body?.baseRevision);
    if (!Number.isSafeInteger(baseRevision) || baseRevision < 0)
      return res.status(400).json({ error: "Workspace revision is required. Reload your workspace and try again." });
    const revisionFilter = baseRevision === 0
      ? { userId: user._id, $or: [{ revision: 0 }, { revision: { $exists: false } }] }
      : { userId: user._id, revision: baseRevision };
    let doc = null;
    try {
      doc = await WorkspaceData.findOneAndUpdate(
        revisionFilter,
        { $set: incoming, $inc: { revision: 1, __v: 1 }, $setOnInsert: { userId: user._id } },
        { upsert: baseRevision === 0, new: true, runValidators: true, setDefaultsOnInsert: true }
      ).lean();
    } catch (error) {
      if (error?.code !== 11000) throw error;
    }
    if (!doc) {
      const latest = await WorkspaceData.findOne({ userId: user._id }).lean();
      return res.status(409).json({ error: "This workspace changed on another device. Your local changes are preserved; reload the latest cloud version before continuing.", conflict: true, workspace: publicSnapshot(latest) });
    }
    return res.status(200).json({ workspace: publicSnapshot(doc), saved: true });
  } catch (error) {
    console.error("[WORKSPACE SYNC] Failed:", error.message);
    return res.status(503).json({ error: "Cloud workspace is temporarily unavailable. Local data has not been removed." });
  }
}
