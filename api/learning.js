import { randomUUID } from "node:crypto";
import { connectDB } from "../lib/db.js";
import { WorkspaceData } from "../lib/models.js";
import { getAuthenticatedUser } from "./auth.js";
import { enforceRateLimit, enforceRequestBodySize, setApiSecurityHeaders } from "../lib/rate-limit.js";
import { calculateNextReview, LEARNING_COLLECTIONS, searchWorkspace } from "../lib/learning-utils.js";

const MAX_RECORD_BYTES = 100_000;
const isObject = value => value && typeof value === "object" && !Array.isArray(value) &&
  (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
const validId = value => typeof value === "string" && value.length > 0 && value.length <= 160;
function publicData(doc) {
  const result = {};
  for (const key of [...LEARNING_COLLECTIONS, "recycleBin", "notifications"]) result[key] = doc?.[key] || [];
  return result;
}
function analytics(data) {
  const sessions = data.pomodoroSessions || [];
  const quizzes = data.quizAttempts || [];
  const events = data.studyEvents || [];
  const totalMinutes = sessions.reduce((sum, item) => sum + Math.min(1440, Math.max(0, Number(item.durationMinutes) || 0)), 0);
  const today = new Date().toISOString().slice(0, 10);
  const todayMinutes = sessions.filter(item => String(item.completedAt || item.date || "").slice(0, 10) === today)
    .reduce((sum, item) => sum + Math.min(1440, Math.max(0, Number(item.durationMinutes) || 0)), 0);
  const scores = quizzes.map(item => Number(item.percentage ?? item.score)).filter(Number.isFinite);
  return {
    totalStudyMinutes: totalMinutes, todayStudyMinutes: todayMinutes,
    quizAttempts: quizzes.length,
    averageQuizScore: scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : 0,
    completedStudyEvents: events.filter(item => item.completed === true).length,
    flashcardsDue: (data.flashcards || []).filter(card => !card.nextReviewAt || new Date(card.nextReviewAt).getTime() <= Date.now()).length
  };
}
export default async function handler(req, res) {
  setApiSecurityHeaders(res);
  res.setHeader("Vary", "Cookie");
  if (!["GET", "POST"].includes(req.method)) {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: "Method not allowed." });
  }
  if (req.method === "POST" && !enforceRequestBodySize(req, res, 120_000)) return;
  if (!(await enforceRateLimit(req, res, { scope: "learning-workspace", limit: 60, windowMs: 60_000 }))) return;
  try {
    const user = await getAuthenticatedUser(req);
    if (!user) return res.status(401).json({ error: "Please log in to use your learning workspace.", code: "AUTHENTICATION_REQUIRED" });
    await connectDB();
    let doc = await WorkspaceData.findOne({ userId: user._id });
    if (!doc) doc = await WorkspaceData.create({ userId: user._id });
    const data = publicData(doc);
    if (req.method === "GET") {
      const action = String(req.query?.action || "all");
      if (action === "analytics") return res.status(200).json({ analytics: analytics(data) });
      if (action === "due") return res.status(200).json({ cards: data.flashcards.filter(card => !card.nextReviewAt || new Date(card.nextReviewAt).getTime() <= Date.now()) });
      return res.status(200).json({ workspace: data, analytics: analytics(data) });
    }
    const body = req.body || {};
    const action = String(body.action || "");
    if (action === "search") {
      const query = String(body.query || "").slice(0, 160);
      return res.status(200).json({ results: searchWorkspace(data, query) });
    }
    if (action === "review-flashcard") {
      if (!validId(body.id)) return res.status(400).json({ error: "A valid flashcard ID is required." });
      const index = data.flashcards.findIndex(card => String(card.id) === body.id);
      if (index < 0) return res.status(404).json({ error: "Flashcard not found." });
      const schedule = calculateNextReview(data.flashcards[index], body.rating);
      data.flashcards[index] = { ...data.flashcards[index], ...schedule };
      doc.flashcards = data.flashcards;
      await doc.save();
      return res.status(200).json({ card: data.flashcards[index] });
    }
    if (action === "upsert-many") {
      const collection = String(body.collection || "");
      const items = body.items;
      if (!LEARNING_COLLECTIONS.includes(collection) || !Array.isArray(items) || items.length < 1 || items.length > 20 || items.some(item => !isObject(item) || !validId(item.id)))
        return res.status(400).json({ error: "A supported collection and 1 to 20 valid records are required." });
      if (Buffer.byteLength(JSON.stringify(items), "utf8") > MAX_RECORD_BYTES)
        return res.status(413).json({ error: "These records are too large." });
      const list = data[collection];
      const byId = new Map(list.map((item, index) => [String(item.id), index]));
      for (const item of items) {
        const index = byId.get(String(item.id));
        if (index === undefined) { byId.set(String(item.id), list.length); list.push(item); }
        else list[index] = { ...list[index], ...item };
      }
      if (list.length > 10000) return res.status(409).json({ error: "Collection limit reached." });
      doc[collection] = list;
      await doc.save();
      return res.status(200).json({ saved: items.length });
    }
    if (action === "upsert") {
      const collection = String(body.collection || "");
      if (!LEARNING_COLLECTIONS.includes(collection) || !isObject(body.item))
        return res.status(400).json({ error: "A supported collection and record are required." });
      if (Buffer.byteLength(JSON.stringify(body.item), "utf8") > MAX_RECORD_BYTES)
        return res.status(413).json({ error: "This record is too large." });
      const id = validId(body.item.id) ? body.item.id : "";
      if (!id) return res.status(400).json({ error: "Record ID must be a non-empty string." });
      const list = data[collection];
      const index = list.findIndex(item => String(item.id) === id);
      if (index >= 0) list[index] = { ...list[index], ...body.item };
      else list.push(body.item);
      if (list.length > 10000) return res.status(409).json({ error: "Collection limit reached." });
      doc[collection] = list;
      await doc.save();
      return res.status(200).json({ item: body.item, saved: true });
    }
    if (action === "trash") {
      const collection = String(body.collection || "");
      if (!LEARNING_COLLECTIONS.includes(collection) || !validId(body.id))
        return res.status(400).json({ error: "A valid collection and record ID are required." });
      const list = data[collection];
      const index = list.findIndex(item => String(item.id) === body.id);
      if (index < 0) return res.status(404).json({ error: "Record not found." });
      const [item] = list.splice(index, 1);
      data.recycleBin.push({ ...item, id: body.id, originalCollection: collection, deletedAt: new Date().toISOString() });
      doc[collection] = list;
      doc.recycleBin = data.recycleBin.slice(-2000);
      await doc.save();
      return res.status(200).json({ trashed: true });
    }
    if (action === "restore") {
      if (!validId(body.id)) return res.status(400).json({ error: "A valid recycle-bin ID is required." });
      const index = data.recycleBin.findIndex(item => String(item.id) === body.id);
      if (index < 0) return res.status(404).json({ error: "Deleted record not found." });
      const [item] = data.recycleBin.splice(index, 1);
      const collection = LEARNING_COLLECTIONS.includes(item.originalCollection) ? item.originalCollection : "notes";
      const { originalCollection, deletedAt, ...restored } = item;
      data[collection].push(restored);
      doc[collection] = data[collection];
      doc.recycleBin = data.recycleBin;
      await doc.save();
      return res.status(200).json({ restored: true, collection });
    }
    if (action === "permanently-delete") {
      if (!validId(body.id)) return res.status(400).json({ error: "A valid recycle-bin ID is required." });
      const remaining = data.recycleBin.filter(item => String(item.id) !== body.id);
      if (remaining.length === data.recycleBin.length) return res.status(404).json({ error: "Deleted record not found." });
      doc.recycleBin = remaining;
      await doc.save();
      return res.status(200).json({ deleted: true });
    }
    if (action === "record-study") {
      const durationMinutes = Number(body.durationMinutes);
      if (!Number.isFinite(durationMinutes) || durationMinutes <= 0 || durationMinutes > 240)
        return res.status(400).json({ error: "Study duration must be between 1 and 240 minutes." });
      const session = { id: randomUUID(), durationMinutes, completedAt: new Date().toISOString(), kind: String(body.kind || "study").slice(0, 40) };
      data.pomodoroSessions.push(session);
      data.studyEvents.push({ id: randomUUID(), type: "study-session", completed: true, durationMinutes, createdAt: session.completedAt });
      doc.pomodoroSessions = data.pomodoroSessions.slice(-5000);
      doc.studyEvents = data.studyEvents.slice(-10000);
      await doc.save();
      return res.status(201).json({ session, analytics: analytics(data) });
    }
    return res.status(400).json({ error: "Unsupported learning action." });
  } catch (error) {
    console.error("[LEARNING WORKSPACE] Failed:", error.message);
    return res.status(503).json({ error: "Learning workspace is temporarily unavailable." });
  }
}
