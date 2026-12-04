import { connectDB } from "../lib/db.js";
import { WorkspaceData } from "../lib/models.js";
import { createAIContext, generateWithFallback } from "../lib/ai-provider.js";
import { requireAuthenticatedFeature } from "../lib/plan-limits.js";
import { enforceRateLimit, enforceRequestBodySize, setApiSecurityHeaders } from "../lib/rate-limit.js";

export default async function handler(req, res) {
  setApiSecurityHeaders(res);
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ error: "Method not allowed." }); }
  if (!enforceRequestBodySize(req, res, 36_000)) return;
  if (!(await enforceRateLimit(req, res, { scope: "study-assistant", limit: 8, windowMs: 15 * 60 * 1000 }))) return;
  const user = await requireAuthenticatedFeature(req, res);
  if (!user) return;
  const question = String(req.body?.question || "").trim().slice(0, 1200);
  const requestedIds = Array.isArray(req.body?.noteIds) ? req.body.noteIds.slice(0, 10).map(String) : [];
  if (question.length < 3) return res.status(400).json({ error: "Ask a question with at least 3 characters." });
  try {
    await connectDB();
    const workspace = await WorkspaceData.findOne({ userId: user._id }).select("notes").lean();
    const allNotes = Array.isArray(workspace?.notes) ? workspace.notes : [];
    const selected = requestedIds.length
      ? allNotes.filter(note => requestedIds.includes(String(note.id)))
      : [...allNotes].sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0)).slice(0, 5);
    const sources = selected.filter(note => typeof note.content === "string" && note.content.trim()).slice(0, 5)
      .map((note, index) => ({ id: String(note.id), title: String(note.title || "Untitled note").slice(0, 180), content: note.content.slice(0, 6500), reference: "S" + (index + 1) }));
    if (!sources.length) return res.status(404).json({ error: "No saved note content was found. Save notes first, then ask the Study Assistant." });
    const context = createAIContext();
    if (!context.providers.length) return res.status(503).json({ error: "No AI provider is configured." });
    const prompt = [
      "You are NoteMap AI's study assistant. Answer the student's question using ONLY the supplied saved-note sources.",
      "Do not invent facts or silently fill gaps with outside knowledge. If the notes do not contain enough information, say exactly what is missing.",
      "Cite claims with source markers like [S1] or [S2]. Use only the provided source IDs.",
      "Explain clearly with headings or bullets where useful. Preserve code and technical terms.",
      "Student question: " + question,
      "Saved note sources:",
      ...sources.map(source => "[" + source.reference + "] " + source.title + "\n" + source.content)
    ].join("\n\n");
    const generated = await generateWithFallback(context, prompt, { maxOutputTokens: 2200 });
    const answer = String(generated.text || "").trim();
    if (!answer) return res.status(503).json({ error: "The Study Assistant returned an empty answer. Try again." });
    return res.status(200).json({ answer, sources: sources.map(({ id, title, reference }) => ({ id, title, reference })) });
  } catch (error) {
    console.error("[STUDY ASSISTANT] Failed:", error.message);
    return res.status(503).json({ error: "The Study Assistant is temporarily unavailable." });
  }
}
