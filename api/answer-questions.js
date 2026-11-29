import { createAIContext, generateWithFallback } from "../lib/ai-provider.js";

const LANGUAGE_RULES = {
  hinglish: "Write in natural Roman Hinglish only. Use English technical terms where appropriate. Do not use Devanagari script.",
  hindi: "Write entirely in clear Hindi using Devanagari script. Keep unavoidable technical terms, formulas, and standard acronyms in English.",
  english: "Write entirely in clear academic English. Do not mix Hindi or Hinglish."
};

function splitIntoBatches(text, maxChars = 7000) {
  const paragraphs = text.split(/\n\s*\n/);
  const batches = [];
  let current = "";
  for (const raw of paragraphs) {
    const block = raw.trim();
    if (!block) continue;
    if (block.length > maxChars) {
      if (current) { batches.push(current); current = ""; }
      let part = "";
      for (const line of block.split("\n")) {
        if (part && part.length + line.length + 1 > maxChars) { batches.push(part); part = ""; }
        part += (part ? "\n" : "") + line;
      }
      if (part) batches.push(part);
    } else if (current && current.length + block.length + 2 > maxChars) {
      batches.push(current); current = block;
    } else { current += (current ? "\n\n" : "") + block; }
  }
  if (current) batches.push(current);
  return batches;
}
export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed." });
  }

  try {
    const {
      questions: rawQuestions = "",
      marksPerAnswer = 5,
      language = "hinglish",
      subject = ""
    } = req.body || {};

    const questions = String(rawQuestions).trim();
    const marks = Number(marksPerAnswer);
    const selectedLanguage = LANGUAGE_RULES[language] ? language : "hinglish";

    if (questions.length < 10) {
      return res.status(400).json({
        error: "Please provide a question list or extract readable text from a PDF."
      });
    }

    if (questions.length > 30000) {
      return res.status(413).json({
        error: "Question paper text is too long. Please split it into smaller parts (maximum 30,000 characters)."
      });
    }

    if (!Number.isInteger(marks) || marks < 1 || marks > 20) {
      return res.status(400).json({
        error: "Marks per answer must be a whole number between 1 and 20."
      });
    }

    const aiContext = createAIContext();

    if (!aiContext.providers.length) {
      return res.status(500).json({
        error: "No AI provider API keys are configured. Add at least one provider key in Vercel Environment Variables."
      });
    }

    const batches = splitIntoBatches(questions);
    // Stream real batch progress to the browser instead of waiting for one buffered response.
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    const sendEvent = (event, payload) => {
      res.write("event: " + event + "\n");
      res.write("data: " + JSON.stringify(payload) + "\n\n");
      res.flush?.();
    };

    sendEvent("start", { totalBatches: batches.length });
    const answerParts = [];
    const usedProviders = new Set();
    const usedModels = new Set();
    console.log("[QUESTION SOLVER] Processing " + batches.length + " batch(es).");

    for (let index = 0; index < batches.length; index += 1) {
      const batchPrompt = [
        "You are an experienced university professor, examiner, and academic answer writer.",
        "Answer EVERY question in this batch in original order. Do not skip or merge questions.",
        "This is batch " + (index + 1) + " of " + batches.length + ". Answer only questions in this batch.",
        "Subject: " + (String(subject).slice(0, 120) || "Not specified"),
        "Marks per answer: " + marks,
        "LANGUAGE LOCK: " + LANGUAGE_RULES[selectedLanguage],
        "Match depth to marks: 1-2 direct; 3-5 definition, explanation and points; 6-10 structured detail and example; 11-20 comprehensive exam-ready answer.",
        "Preserve question and sub-question labels. Start every main answer with a level-2 Markdown heading using its original label and a short title (example: ## Q1. Explain the OSI model). Keep sub-parts under that question heading; never create a new Q-number for examples or numbered answer steps. Explain formulas and show numerical steps. Do not invent data. State assumptions when needed.",
        "Use clear Markdown headings and tables only when useful. Do not wrap the response in a code block.",
        "Use Mermaid fenced diagrams only when useful; each Mermaid statement must be on its own actual line.",
        "For a visually helpful labeled illustration, include at most one placeholder in this batch: ![Detailed English image prompt](generate-image). Do not invent remote image URLs.",
        "Start with the original question labels. Do not add a batch title or recap.",
        "QUESTION PAPER BATCH " + (index + 1) + " OF " + batches.length + ":\n---\n" + batches[index] + "\n---",
        "Verify that every question in this batch has a corresponding answer."
      ].join("\n\n");
      console.log("[QUESTION SOLVER] Generating batch " + (index + 1) + "/" + batches.length + ".");
      sendEvent("progress", {
        currentBatch: index + 1,
        totalBatches: batches.length,
        status: "processing"
      });
      const generated = await generateWithFallback(aiContext, batchPrompt, { maxOutputTokens: 6000 });
      const answerText = String(generated.text || "").trim();
      if (!answerText) throw new Error("AI returned an empty answer for batch " + (index + 1) + " of " + batches.length + ".");
      answerParts.push(answerText);
      sendEvent("progress", {
        currentBatch: index + 1,
        totalBatches: batches.length,
        status: "completed"
      });
      usedProviders.add(generated.provider);
      usedModels.add(generated.model);
    }

    const answerText = answerParts.join("\n\n---\n\n").trim();
    if (!answerText) throw new Error("The AI provider returned an empty answer.");
    sendEvent("complete", {
      answers: answerText,
      provider: [...usedProviders].join(", "),
      model: [...usedModels].join(", "),
      batchesProcessed: batches.length,
      marksPerAnswer: marks
    });
    return res.end();
  } catch (error) {
    console.error("[QUESTION SOLVER] Generation failed:", error);
    const message = error.message || "Could not generate answers. Please try again.";
    if (res.headersSent) {
      if (!res.destroyed && !res.writableEnded) {
        res.write("event: failure\n");
        res.write("data: " + JSON.stringify({ error: message }) + "\n\n");
        return res.end();
      }
      return;
    }
    return res.status(Number(error.status) || 500).json({ error: message });
  }
}
