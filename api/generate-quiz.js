import { createAIContext, generateWithFallback } from "../lib/ai-provider.js";
import { enforceRateLimit, enforceRequestBodySize, setApiSecurityHeaders } from "../lib/rate-limit.js";
import { enforcePlanQuota } from "../lib/plan-limits.js";

const LANGUAGE_GUIDANCE = {
  hinglish: "Write question text, option text and explanations in natural Roman Hinglish. Keep technical terms in English. Never use Devanagari.",
  hindi: "Write question text, option text and explanations in clear Hindi using Devanagari. Keep standard technical terms in English.",
  english: "Write all question text, option text and explanations in clear academic English."
};

function parseQuizJson(text) {
  const cleaned = String(text || "").trim().replace(/^\`\`\`(?:json)?\s*/i, "").replace(/\s*\`\`\`$/, "");
  // Providers sometimes wrap JSON in prose. Extract the first complete JSON object
  // instead of slicing to the last brace (which can include trailing commentary).
  const start = cleaned.indexOf("{");
  if (start < 0) throw new Error("The quiz response did not contain a JSON object.");
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < cleaned.length; i += 1) {
    const char = cleaned[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return JSON.parse(cleaned.slice(start, i + 1));
    }
  }
  throw new Error("The quiz response contained incomplete JSON.");
}

function normalizeQuizQuestions(parsed, count) {
  const source = Array.isArray(parsed) ? parsed : parsed?.questions;
  if (!Array.isArray(source) || source.length !== count) {
    throw new Error("The quiz generator returned an incomplete question set.");
  }
  return source.map((item, index) => {
    const question = String(item?.question || item?.prompt || "").trim().slice(0, 700);
    const options = Array.isArray(item?.options)
      ? item.options.map((option) => String(typeof option === "object" ? option?.text || option?.label || option?.value || "" : option || "").trim().slice(0, 300))
      : [];
    const rawAnswer = item?.correctIndex ?? item?.correct_index ?? item?.answerIndex ?? item?.correctAnswerIndex;
    let correctIndex = Number(rawAnswer);
    if (rawAnswer === undefined && item?.correctAnswer !== undefined) {
      correctIndex = options.findIndex((option) => option.toLocaleLowerCase() === String(item.correctAnswer).trim().toLocaleLowerCase());
    }
    if (rawAnswer === undefined && item?.answer !== undefined && !Number.isInteger(correctIndex)) {
      correctIndex = options.findIndex((option) => option.toLocaleLowerCase() === String(item.answer).trim().toLocaleLowerCase());
    }
    const explanation = String(item?.explanation || item?.rationale || item?.reason || "").trim().slice(0, 900);
    if (!question || options.length !== 4 || options.some((option) => !option) ||
        new Set(options.map((option) => option.toLocaleLowerCase())).size !== 4 ||
        !Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex > 3 || !explanation) {
      throw new Error("The quiz generator returned an invalid question at position " + (index + 1) + ".");
    }
    return { id: "q" + (index + 1), question, options, correctIndex, explanation };
  });
}

export default async function handler(req, res) {
  setApiSecurityHeaders(res);
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed." });
  }
  if (!enforceRequestBodySize(req, res, 5000)) return;
  if (!(await enforceRateLimit(req, res, { scope: "generate-quiz", limit: 5 }))) return;
  if (!(await enforcePlanQuota(req, res, "quizzes"))) return;

  try {
    const { topic: rawTopic = "", count: rawCount = 5, difficulty = "intermediate", language = "hinglish" } = req.body || {};
    const topic = String(rawTopic).trim().slice(0, 120);
    const count = Number(rawCount);
    if (topic.length < 2) return res.status(400).json({ error: "Enter a topic with at least 2 characters." });
    if (!Number.isInteger(count) || count < 3 || count > 10) return res.status(400).json({ error: "Choose between 3 and 10 questions." });
    const level = ["beginner", "intermediate", "advanced"].includes(difficulty) ? difficulty : "intermediate";
    const languageRule = LANGUAGE_GUIDANCE[language] || LANGUAGE_GUIDANCE.hinglish;
    const aiContext = createAIContext();
    if (!aiContext.providers.length) return res.status(503).json({ error: "No AI provider is configured. Add an AI provider key in Vercel Environment Variables." });

    const prompt = [
      "You are an expert educator creating a fair multiple-choice practice quiz.",
      "Create exactly " + count + " original, unambiguous MCQs about: " + topic + ".",
      "Difficulty: " + level + ".",
      "Language: " + languageRule,
      "Each question must have exactly four distinct options, exactly one unambiguously correct answer, and a concise educational explanation.",
      "Avoid trick wording, duplicate questions, 'all of the above', and facts that depend on current events.",
      "Make questions test understanding and application, not only memorization.",
      "Return ONLY valid JSON with this exact shape:",
      '{"questions":[{"question":"...","options":["...","...","...","..."],"correctIndex":0,"explanation":"..."}]}',
      "correctIndex must be a zero-based integer from 0 to 3. Do not include markdown fences or extra keys."
    ].join("\n");

    let questions;
    let lastValidationError;
    // One format-repair retry handles providers that return almost-valid JSON
    // or use common answer-field aliases despite the requested schema.
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const retryPrompt = attempt === 0 ? prompt : [
        prompt,
        "Your previous response did not pass validation: " + lastValidationError.message,
        "Regenerate the entire quiz. Return one complete JSON object only. Use exactly the requested keys and ensure every question has four unique string options, a numeric zero-based correctIndex, and a non-empty explanation."
      ].join("\\n");
      const generated = await generateWithFallback(aiContext, retryPrompt, { maxOutputTokens: 4500 });
      try {
        questions = normalizeQuizQuestions(parseQuizJson(generated.text), count);
        break;
      } catch (error) {
        lastValidationError = error;
        if (attempt === 1) throw error;
      }
    }
    return res.status(200).json({ topic, difficulty: level, questions });
  } catch (error) {
    console.error("[QUIZ GENERATION] Failed:", error);
    const status = Number(error.status);
    const message = status === 429 || status === 503
      ? "AI is temporarily rate-limited. Please try again shortly."
      : "Could not generate a valid quiz. Please try again.";
    return res.status(status === 429 || status === 503 ? 503 : 500).json({ error: message });
  }
}
