import { enforceRateLimit, enforceRequestBodySize, setApiSecurityHeaders } from "../lib/rate-limit.js";
import { requireAuthenticatedFeature } from "../lib/plan-limits.js";

const IMAGE_MODEL = process.env.IMAGE_MODEL || "gemini-3.1-flash-lite-image";

export default async function handler(req, res) {
  setApiSecurityHeaders(res);
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ error: "Method not allowed." }); }
  if (!enforceRequestBodySize(req, res, 4_000)) return;
  if (!(await enforceRateLimit(req, res, { scope: "image-generate", limit: 4 }))) return;
  if (!(await requireAuthenticatedFeature(req, res))) return;
  const apiKey = process.env.IMAGE_API_KEY || process.env.GEMINI_API_KEY;
  if (!apiKey) return res.status(503).json({ error: "Image generation is not configured. Add GEMINI_API_KEY (or IMAGE_API_KEY) to .env.local and Vercel Environment Variables." });

  const prompt = String(req.body?.prompt || "").trim();
  if (prompt.length < 12) return res.status(400).json({ error: "Please provide a more descriptive image prompt." });
  if (prompt.length > 1200) return res.status(413).json({ error: "Image prompt is too long (maximum 1,200 characters)." });

  try {
    const endpoint = "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(IMAGE_MODEL) + ":generateContent";
    const response = await fetch(endpoint, {
      method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      signal: AbortSignal.timeout(55000),
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: "Create one accurate educational illustration in a clean textbook infographic style, balanced composition, high contrast, legible minimal labels, no decorative border. " + prompt }]}],
        generationConfig: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: "16:9", imageSize: "1K" } }
      })
    });
    const raw = await response.text();
    let data;
    try { data = raw ? JSON.parse(raw) : {}; } catch { throw new Error("Image provider returned an invalid response."); }
    if (!response.ok) { const error = new Error(data?.error?.message || "Gemini image generation request failed."); error.status = response.status; throw error; }
    const parts = data?.candidates?.flatMap((candidate) => candidate?.content?.parts || []) || [];
    const inline = parts.map((part) => part.inlineData || part.inline_data).find((part) => part?.data);
    if (!inline?.data) throw new Error("The image model returned no image. Check Gemini API access, model availability, and quota.");
    return res.status(200).json({ image: inline.data, mimeType: inline.mimeType || inline.mime_type || "image/png", model: IMAGE_MODEL });
  } catch (error) {
    console.error("[IMAGE GENERATION] Failed:", error);
    const status = Number(error.status);
    const message = status === 429 ? "Image generation is temporarily rate-limited. Please try again shortly." : status === 401 || status === 403 ? "Image generation credentials were rejected. Check the server configuration." : "Could not generate the image. Please try again.";
    return res.status(status === 429 ? 503 : 502).json({ error: message });
  }
}
export const config = { maxDuration: 60 };
