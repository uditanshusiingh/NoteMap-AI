import analyzeFrames from "../lib/api-handlers/analyze-frames.js";
import answerQuestions from "../lib/api-handlers/answer-questions.js";
import auth from "../lib/api-handlers/auth.js";
import clientError from "../lib/api-handlers/client-error.js";
import generateDiagram from "../lib/api-handlers/generate-diagram.js";
import generateFlashcards from "../lib/api-handlers/generate-flashcards.js";
import generateImage from "../lib/api-handlers/generate-image.js";
import generateQuiz from "../lib/api-handlers/generate-quiz.js";
import generate from "../lib/api-handlers/generate.js";
import health from "../lib/api-handlers/health.js";
import learning from "../lib/api-handlers/learning.js";
import proRefundRequest from "../lib/api-handlers/pro-refund-request.js";
import pro from "../lib/api-handlers/pro.js";
import pdfAccess from "../lib/api-handlers/pdf-access.js";
import pdfCheckout from "../lib/api-handlers/pdf-checkout.js";
import pdfVerify from "../lib/api-handlers/pdf-verify.js";
import razorpayWebhook from "../lib/api-handlers/razorpay-webhook.js";
import studyAssistant from "../lib/api-handlers/study-assistant.js";
import transcribe from "../lib/api-handlers/transcribe.js";
import mediaJobs from "../lib/api-handlers/media-jobs.js";
import workspace from "../lib/api-handlers/workspace.js";

export const config = { api: { bodyParser: false }, maxDuration: 300 };

const handlers = {
  "analyze-frames": analyzeFrames,
  "answer-questions": answerQuestions,
  auth,
  "client-error": clientError,
  "generate-diagram": generateDiagram,
  "generate-flashcards": generateFlashcards,
  "generate-image": generateImage,
  "generate-quiz": generateQuiz,
  generate,
  health,
  learning,
  "media-jobs": mediaJobs,
  "pro-refund-request": proRefundRequest,
  pro,
  "pdf-access": pdfAccess,
  "pdf-checkout": pdfCheckout,
  "pdf-verify": pdfVerify,
  "razorpay-webhook": razorpayWebhook,
  "study-assistant": studyAssistant,
  transcribe,
  workspace
};

async function readRequestBody(req, maxBytes = 4_000_000) {
  if (req.body !== undefined && req.body !== null) return req.body;
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > maxBytes) {
      const error = new Error("Request body too large.");
      error.statusCode = 413;
      throw error;
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

export default async function handler(req, res) {
  const url = new URL(req.url || "/", "http://localhost");
  const route = String(req.query?.route || url.searchParams.get("route") || "").replace(/^\/+|\/+$/g, "");
  const action = url.searchParams.get("action");
  const selected = handlers[route];
  if (!selected) return res.status(404).json({ error: "Unknown API route." });

  try {
    const rawBody = await readRequestBody(req);
    if (route === "razorpay-webhook") {
      req.body = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody || "");
    } else if (Buffer.isBuffer(rawBody) && rawBody.length) {
      const contentType = String(req.headers["content-type"] || "");
      if (contentType.includes("application/json")) {
        try { req.body = JSON.parse(rawBody.toString("utf8")); }
        catch { return res.status(400).json({ error: "Invalid JSON request body." }); }
      } else {
        req.body = rawBody;
      }
    } else if (req.body == null) {
      req.body = {};
    }
    if (route === "pro" && action && !req.query?.action) {
      req.query = { ...(req.query || {}), action };
    }
    return await selected(req, res);
  } catch (error) {
    if (error.statusCode === 413) return res.status(413).json({ error: error.message });
    console.error("[API ROUTER]", error);
    return res.status(500).json({ error: "API request could not be processed." });
  }
}
