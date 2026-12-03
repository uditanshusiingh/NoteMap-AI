export const config = { api: { bodyParser: { sizeLimit: "4mb" } } };

import { enforceRateLimit, enforceRequestBodySize, setApiSecurityHeaders } from "../lib/rate-limit.js";
import { validateJpegDataUrl } from "../lib/file-validation.js";
import { requireAuthenticatedFeature } from "../lib/plan-limits.js";

const MAX_FRAMES = 6;
const MAX_IMAGE_BYTES = 650_000;

async function analyzeWithGemini(apiKey, frames) {
  const parts = [
    { text: "Read and explain the educational content visible in these video frames. Extract slide text, headings, formulas, code, labels, diagrams and the sequence of concepts. Do not invent words that are not visible. Return clean plain text grouped by frame/time order so it can be converted into study notes." },
    ...frames.map((frame) => ({
      inline_data: {
        mime_type: "image/jpeg",
        data: frame.replace(/^data:image\/[^;]+;base64,/, "")
      }
    }))
  ];
  const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=" + encodeURIComponent(apiKey), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ contents: [{ parts }], generationConfig: { temperature: 0.1, maxOutputTokens: 5000 } }),
    signal: AbortSignal.timeout(25000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data?.error?.message || "Gemini vision request failed (HTTP " + response.status + ").");
  return (data?.candidates?.[0]?.content?.parts || []).map((part) => part.text || "").join("\n").trim();
}

async function analyzeWithOpenAI(apiKey, frames) {
  const content = [
    { type: "text", text: "Extract all readable educational content from these video frames: slide text, headings, formulas, code, diagram labels and key visual explanations. Preserve the frame order. Do not hallucinate unreadable text." },
    ...frames.map((image_url) => ({ type: "image_url", image_url: { url: image_url, detail: "high" } }))
  ];
  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + apiKey },
    body: JSON.stringify({ model: process.env.OPENAI_VISION_MODEL || "gpt-4o-mini", messages: [{ role: "user", content }], max_tokens: 5000, temperature: 0.1 }),
    signal: AbortSignal.timeout(25000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data?.error?.message || "OpenAI vision request failed (HTTP " + response.status + ").");
  return String(data?.choices?.[0]?.message?.content || "").trim();
}

export default async function handler(req, res) {
  setApiSecurityHeaders(res);
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed." });
  }
  if (!enforceRequestBodySize(req, res, 3_900_000)) return;
  if (!(await enforceRateLimit(req, res, { scope: "video-frame-analysis", limit: 4 }))) return;
  if (!(await requireAuthenticatedFeature(req, res))) return;

  const frames = Array.isArray(req.body?.frames) ? req.body.frames : [];
  if (!frames.length || frames.length > MAX_FRAMES) {
    return res.status(400).json({ error: "Provide between 1 and 6 extracted video frames." });
  }
  for (const frame of frames) {
    const validation = validateJpegDataUrl(frame, { maxBytes: MAX_IMAGE_BYTES, maxPixels: 20_000_000 });
    if (!validation.valid) return res.status(validation.status).json({ error: validation.error });
  }

  const failures = [];
  try {
    if (process.env.GEMINI_API_KEY) {
      try {
        const text = await analyzeWithGemini(process.env.GEMINI_API_KEY, frames);
        if (text.length >= 30) return res.status(200).json({ text, provider: "Gemini Vision", framesAnalyzed: frames.length });
        failures.push("Gemini Vision returned no readable content.");
      } catch (error) { failures.push(error.message); }
    }
    if (process.env.OPENAI_API_KEY) {
      try {
        const text = await analyzeWithOpenAI(process.env.OPENAI_API_KEY, frames);
        if (text.length >= 30) return res.status(200).json({ text, provider: "OpenAI Vision", framesAnalyzed: frames.length });
        failures.push("OpenAI Vision returned no readable content.");
      } catch (error) { failures.push(error.message); }
    }
    if (!process.env.GEMINI_API_KEY && !process.env.OPENAI_API_KEY) {
      return res.status(503).json({ code: "VISION_PROVIDER_NOT_CONFIGURED", error: "Video frame analysis needs GEMINI_API_KEY or OPENAI_API_KEY in Vercel Environment Variables." });
    }
    return res.status(502).json({ code: "VISION_ANALYSIS_FAILED", error: "Video frame analysis providers failed. " + failures.join(" | ") });
  } catch (error) {
    console.error("[VIDEO FRAME ANALYSIS]", error);
    return res.status(500).json({ error: "Could not analyze video frames." });
  }
}
