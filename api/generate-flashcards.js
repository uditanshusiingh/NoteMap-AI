import { randomUUID } from "node:crypto";
import { createAIContext, generateWithFallback } from "../lib/ai-provider.js";
import { enforceRateLimit, enforceRequestBodySize, setApiSecurityHeaders } from "../lib/rate-limit.js";
import { requireAuthenticatedFeature } from "../lib/plan-limits.js";

function parseObject(text) {
  const cleaned = String(text || "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const start = cleaned.indexOf("{");
  if (start < 0) throw new Error("Missing JSON object.");
  let depth = 0, quoted = false, escaped = false;
  for (let i = start; i < cleaned.length; i += 1) {
    const char = cleaned[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === "{") depth += 1;
    else if (char === "}" && --depth === 0) return JSON.parse(cleaned.slice(start, i + 1));
  }
  throw new Error("Incomplete JSON response.");
}
function normalizeCards(parsed, count) {
  if (!Array.isArray(parsed?.cards) || parsed.cards.length !== count) throw new Error("Incomplete flashcard set.");
  return parsed.cards.map((card, index) => {
    const front = String(card?.front || card?.question || "").trim().slice(0, 500);
    const back = String(card?.back || card?.answer || "").trim().slice(0, 1800);
    if (!front || !back) throw new Error("Invalid flashcard at position " + (index + 1));
    return { id: randomUUID(), front, back, createdAt: new Date().toISOString(), repetitions: 0, intervalDays: 0, easeFactor: 2.5 };
  });
}
export default async function handler(req, res) {
  setApiSecurityHeaders(res);
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ error: "Method not allowed." }); }
  if (!enforceRequestBodySize(req, res, 16_000)) return;
  if (!(await enforceRateLimit(req, res, { scope: "generate-flashcards", limit: 5, windowMs: 15 * 60 * 1000 }))) return;
  if (!(await requireAuthenticatedFeature(req, res))) return;
  const topic = String(req.body?.topic || "").trim().slice(0, 120);
  const sourceText = String(req.body?.sourceText || "").trim().slice(0, 12_000);
  const count = Number(req.body?.count || 10);
  const language = ["english", "hindi", "hinglish"].includes(req.body?.language) ? req.body.language : "hinglish";
  if (topic.length < 2 && sourceText.length < 80) return res.status(400).json({ error: "Enter a topic or provide at least 80 characters of source text." });
  if (!Number.isInteger(count) || count < 3 || count > 20) return res.status(400).json({ error: "Choose between 3 and 20 flashcards." });
  const languageInstruction = language === "hinglish" ? "Natural Roman Hinglish. Keep technical terms in English. Never use Devanagari." : language === "hindi" ? "Clear Hindi in Devanagari, preserving standard technical terms in English." : "Clear academic English only.";
  try {
    const context = createAIContext();
    if (!context.providers.length) return res.status(503).json({ error: "No AI provider is configured." });
    const prompt = [
      "You are an expert educator and spaced-repetition flashcard author.",
      "Create exactly " + count + " concise, self-contained flashcards.",
      topic ? "Topic: " + topic : "",
      sourceText ? "Use only the supplied source text for factual claims:\n" + sourceText : "Use accurate, stable educational knowledge about the topic.",
      "Language: " + languageInstruction,
      "Each front should test one important concept. Each back should give a precise answer with a brief explanation where useful.",
      "Avoid duplicate cards, vague questions, multi-part questions and unsupported facts.",
      'Return ONLY JSON: {"cards":[{"front":"question","back":"answer"}]}'
    ].filter(Boolean).join("\n\n");
    const generated = await generateWithFallback(context, prompt, { maxOutputTokens: Math.min(6000, count * 240) });
    let cards;
    try { cards = normalizeCards(parseObject(generated.text), count); }
    catch (firstError) {
      const retry = await generateWithFallback(context, prompt + "\n\nYour previous response was invalid: " + firstError.message + ". Regenerate the complete JSON with exactly " + count + " non-empty front/back pairs.", { maxOutputTokens: Math.min(6000, count * 240) });
      cards = normalizeCards(parseObject(retry.text), count);
    }
    return res.status(200).json({ cards, topic, provider: generated.provider });
  } catch (error) {
    console.error("[FLASHCARD GENERATION] Failed:", error.message);
    return res.status(503).json({ error: "Could not generate valid flashcards right now. Please try again." });
  }
}
