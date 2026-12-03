export const config = { api: { bodyParser: { sizeLimit: "4mb" } } };

import { enforceRateLimit, enforceRequestBodySize, setApiSecurityHeaders } from "../lib/rate-limit.js";
import { validateAudioUpload } from "../lib/file-validation.js";
import { requireAuthenticatedFeature } from "../lib/plan-limits.js";

const MAX_AUDIO_BYTES = 2_800_000;

export default async function handler(req, res) {
  setApiSecurityHeaders(res);
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed." });
  }
  if (!enforceRequestBodySize(req, res, 3_900_000)) return;
  if (!(await enforceRateLimit(req, res, { scope: "audio-transcription", limit: 4 }))) return;
  if (!(await requireAuthenticatedFeature(req, res))) return;

  try {
    const { audioBase64 = "", fileName = "lecture-audio.mp3", mimeType = "audio/mpeg", language = "" } = req.body || {};
    if (typeof audioBase64 !== "string" || !audioBase64 || audioBase64.length > 3_800_000)
      return res.status(400).json({ error: "Choose a valid audio file before transcribing." });
    const encoded = audioBase64.replace(/^data:[^;]+;base64,/i, "");
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded))
      return res.status(400).json({ error: "Audio data is malformed." });
    const audio = Buffer.from(encoded, "base64");
    if (!audio.length) return res.status(400).json({ error: "Choose an audio file before transcribing." });
    if (audio.length > MAX_AUDIO_BYTES)
      return res.status(413).json({ error: "Audio file must be 2.8 MB or smaller for direct upload. Compress it or split it into shorter parts." });
    if (String(fileName).length > 120)
      return res.status(400).json({ error: "Audio file name is too long." });
    const validation = validateAudioUpload({ buffer: audio, mimeType, fileName });
    if (!validation.valid) return res.status(validation.status).json({ error: validation.error });

    const providers = [
      process.env.GROQ_API_KEY && {
        name: "Groq",
        key: process.env.GROQ_API_KEY,
        endpoint: "https://api.groq.com/openai/v1/audio/transcriptions",
        model: process.env.GROQ_TRANSCRIPTION_MODEL || "whisper-large-v3-turbo"
      },
      process.env.OPENAI_API_KEY && {
        name: "OpenAI",
        key: process.env.OPENAI_API_KEY,
        endpoint: "https://api.openai.com/v1/audio/transcriptions",
        model: process.env.OPENAI_TRANSCRIPTION_MODEL || "whisper-1"
      }
    ].filter(Boolean);

    if (!providers.length) {
      return res.status(503).json({
        code: "TRANSCRIPTION_PROVIDER_NOT_CONFIGURED",
        error: "Audio transcription is not configured yet. Add GROQ_API_KEY or OPENAI_API_KEY in Vercel Environment Variables."
      });
    }

    const failures = [];
    for (const provider of providers) {
      try {
        const form = new FormData();
        form.append("file", new Blob([audio], { type: mimeType }), String(fileName).slice(0, 120));
        form.append("model", provider.model);
        form.append("response_format", "json");
        if (/^[a-z]{2,3}(-[A-Z]{2})?$/.test(language)) form.append("language", language);

        const response = await fetch(provider.endpoint, {
          method: "POST",
          headers: { Authorization: "Bearer " + provider.key },
          body: form,
          signal: AbortSignal.timeout(25000)
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(payload?.error?.message || provider.name + " transcription failed (HTTP " + response.status + ").");
        const transcript = String(payload.text || "").trim();
        if (transcript.length < 20) throw new Error(provider.name + " returned an empty or very short transcript.");
        return res.status(200).json({ transcript, provider: provider.name, characters: transcript.length });
      } catch (error) {
        failures.push(error.message || "Provider request failed.");
      }
    }

    return res.status(502).json({
      code: "AUDIO_TRANSCRIPTION_FAILED",
      error: "Audio transcription providers could not process this file. " + failures.join(" | ")
    });
  } catch (error) {
    console.error("[AUDIO TRANSCRIPTION]", error);
    return res.status(500).json({ error: "Audio transcription failed unexpectedly. Try another file or paste a transcript." });
  }
}
