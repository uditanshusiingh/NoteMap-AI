import { randomUUID } from "node:crypto";
import { connectDB } from "../lib/db.js";
import { WorkspaceData } from "../lib/models.js";
import { getAuthenticatedUser } from "./auth.js";
import { enforceRateLimit, enforceRequestBodySize, setApiSecurityHeaders } from "../lib/rate-limit.js";
import { calculateNextReview, LEARNING_COLLECTIONS, searchWorkspace, normalizeDailyGoal } from "../lib/learning-utils.js";

const MAX_RECORD_BYTES = 100_000;
const MAX_COLLECTION_ITEMS = { notes: 500, collections: 200, studyPlans: 200, quizAttempts: 1000, flashcards: 5000, bookmarks: 2000, knowledgeGraph: 3000, pomodoroSessions: 5000, calendarEvents: 2000, studyEvents: 10000, templates: 500 };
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
  const dayKey = value => String(value || "").slice(0, 10);
  const minutesByDay = new Map();
  for (const item of sessions) {
    const day = dayKey(item.completedAt || item.date || item.createdAt);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    minutesByDay.set(day, (minutesByDay.get(day) || 0) + Math.min(1440, Math.max(0, Number(item.durationMinutes) || 0)));
  }
  const totalMinutes = [...minutesByDay.values()].reduce((sum, value) => sum + value, 0);
  const today = new Date().toISOString().slice(0, 10);
  const todayMinutes = minutesByDay.get(today) || 0;
  let streakDays = 0;
  const cursor = new Date(today + "T00:00:00.000Z");
  if (!minutesByDay.has(today)) cursor.setUTCDate(cursor.getUTCDate() - 1);
  while (minutesByDay.has(cursor.toISOString().slice(0, 10)) && streakDays < 3650) {
    streakDays += 1;
    cursor.setUTCDate(cursor.getUTCDate() - 1);
  }
  const weeklyStudyMinutes = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(today + "T00:00:00.000Z");
    date.setUTCDate(date.getUTCDate() - (6 - index));
    const key = date.toISOString().slice(0, 10);
    return { date: key, minutes: minutesByDay.get(key) || 0 };
  });
  const scores = quizzes.map(item => Number(item.percentage ?? item.score)).filter(value => Number.isFinite(value) && value >= 0 && value <= 100);
  const topicScores = new Map();
  for (const quiz of quizzes) {
    const topic = String(quiz.subject || quiz.topic || "General").slice(0, 80);
    const score = Number(quiz.percentage ?? quiz.score);
    if (!Number.isFinite(score) || score < 0 || score > 100) continue;
    const entry = topicScores.get(topic) || { topic, total: 0, attempts: 0 };
    entry.total += score;
    entry.attempts += 1;
    topicScores.set(topic, entry);
  }
  const performance = [...topicScores.values()].map(item => ({ topic: item.topic, averageScore: Math.round(item.total / item.attempts), attempts: item.attempts }));
  const completed = events.filter(item => item.completed === true).length;
  return {
    totalStudyMinutes: totalMinutes, todayStudyMinutes: todayMinutes, weeklyStudyMinutes, streakDays,
    quizAttempts: quizzes.length,
    averageQuizScore: scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : 0,
    completedStudyEvents: completed, totalStudyEvents: events.length,
    revisionCompletion: events.length ? Math.round(completed / events.length * 100) : 0,
    strongestTopics: [...performance].sort((a, b) => b.averageScore - a.averageScore).slice(0, 3),
    weakestTopics: [...performance].sort((a, b) => a.averageScore - b.averageScore).slice(0, 3),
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
    if (action === "set-daily-goal") {\n      const dailyGoal = Number(body.dailyGoal);\n      if (!Number.isInteger(dailyGoal) || dailyGoal < 10 || dailyGoal > 600)\n        return res.status(400).json({ error: "Daily goal must be between 10 and 600 minutes." });\n      doc.dailyGoal = dailyGoal;\n      await doc.save();\n      return res.status(200).json({ dailyGoal: doc.dailyGoal });\n    }\n    if (action === "review-flashcard") {
      if (!validId(body.id)) return res.status(400).json({ error: "A valid flashcard ID is required." });
      const index = data.flashcards.findIndex(card => String(card.id) === body.id);
      if (index < 0) return res.status(404).json({ error: "Flashcard not found." });
      const schedule = calculateNextReview(data.flashcards[index], body.rating);
      data.flashcards[index] = { ...data.flashcards[index], ...schedule };
      doc.flashcards = data.flashcards;
      doc.revision = (Number(doc.revision) || 0) + 1;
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
      if (list.length > MAX_COLLECTION_ITEMS[collection]) return res.status(409).json({ error: "Collection limit reached." });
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
