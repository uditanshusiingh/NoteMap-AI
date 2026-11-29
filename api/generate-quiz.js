import { createAIContext, generateWithFallback } from "../lib/ai-provider.js";
import { enforceRateLimit, enforceRequestBodySize, setApiSecurityHeaders } from "../lib/rate-limit.js";

const LANGUAGE_GUIDANCE = {
  hinglish: "Write question text, option text and explanations in natural Roman Hinglish. Keep technical terms in English. Never use Devanagari.",
  hindi: "Write question text, option text and explanations in clear Hindi using Devanagari. Keep standard technical terms in English.",
  english: "Write all question text, option text and explanations in clear academic English."
};

function parseQuizJson(text) {
  const cleaned = String(text || "").trim()
    .replace(/^\`\`\`(?:json)?\s*/i, "")
    .replace(/\s*\`\`\`$/, "");
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("The quiz response was not valid JSON.");
  return JSON.parse(cleaned.slice(start, end + 1));
}

export default async function handler(req, res) {
  setApiSecurityHeaders(res);
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed." });
  }
  if (!enforceRequestBodySize(req, res, 5000)) return;
  if (!(await enforceRateLimit(req, res, { scope: "generate-quiz", limit: 5 }))) return;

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

    const generated = await generateWithFallback(aiContext, prompt, { maxOutputTokens: 3500 });
    const parsed = parseQuizJson(generated.text);
    if (!Array.isArray(parsed.questions) || parsed.questions.length !== count) {
      throw new Error("The quiz generator returned an incomplete question set.");
    }
    const questions = parsed.questions.map((item, index) => {
      const question = String(item?.question || "").trim().slice(0, 700);
      const options = Array.isArray(item?.options) ? item.options.map((option) => String(option || "").trim().slice(0, 300)) : [];
      const correctIndex = Number(item?.correctIndex);
      const explanation = String(item?.explanation || "").trim().slice(0, 900);
      if (!question || options.length !== 4 || options.some((option) => !option) ||
          new Set(options.map((option) => option.toLocaleLowerCase())).size !== 4 ||
          !Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex > 3 || !explanation) {
        throw new Error("The quiz generator returned an invalid question at position " + (index + 1) + ".");
      }
      return { id: "q" + (index + 1), question, options, correctIndex, explanation };
    });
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
