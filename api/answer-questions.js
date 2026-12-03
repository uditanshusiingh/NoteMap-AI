import { createAIContext, generateWithFallback } from "../lib/ai-provider.js";
import { enforceRateLimit, enforceRequestBodySize, setApiSecurityHeaders } from "../lib/rate-limit.js";
import { requireAuthenticatedFeature } from "../lib/plan-limits.js";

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
  setApiSecurityHeaders(res);
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed." });
  }

  if (!enforceRequestBodySize(req, res, 40_000)) return;
  if (!(await enforceRateLimit(req, res, { scope: "question-solver", limit: 8 }))) return;
  if (!(await requireAuthenticatedFeature(req, res))) return;

  try {
    const {
      questions: rawQuestions = "",
      marksPerAnswer = 5,
      detectQuestionMarks = true,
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
        "Default marks per answer: " + marks,
        detectQuestionMarks
          ? "QUESTION-WISE MARKS: Detect explicit marks written beside each question (examples: [10 marks], (5 marks), 10M, 5 marks). Use that question-specific value instead of the default. If no marks are stated for a question, use the default of " + marks + ". Never infer a different mark value without an explicit label."
          : "QUESTION-WISE MARKS: Ignore any marks written beside individual questions and use the default of " + marks + " for every answer.",
        "LANGUAGE LOCK: " + LANGUAGE_RULES[selectedLanguage],
        "Match depth to marks: 1-2 marks = precise definition; 3-5 marks = definition, clear explanation and 4-6 relevant points; 6-10 marks = structured explanation, working/steps and a relevant example; 11-20 marks = comprehensive exam-ready answer with subheadings, examples and limitations where relevant. Never pad with repetitive filler.",
        "Preserve the exact original question and sub-question labels. Start every main answer with a level-2 Markdown heading using its original label and a short accurate title (example: ## Q1. Explain the OSI model). Keep all sub-parts under that question heading; never create a new Q-number for examples or numbered answer steps. Answer the actual question directly before adding background. Do not skip any requested part. Explain formulas with symbols and numerical steps. Do not invent facts or data; state assumptions when needed.",
        "FORMAT RULES (important): Use valid Markdown with real line breaks between every heading, paragraph, list item and table row. Prefer short paragraphs and numbered/bulleted lists. DO NOT use Markdown tables for descriptive explanations, architecture layers, advantages/disadvantages or comparisons; present those as clearly labeled numbered points instead. Use a table only for compact data that genuinely needs columns, and then put the header, separator and EVERY row on its own separate line. Never join table rows together.",
        "CODE FORMATTING RULES (mandatory): Whenever a question contains source code or your answer includes code, NEVER place code inside a normal paragraph or inline code. Put the complete snippet in a fenced Markdown code block with the correct language tag (```javascript, ```cpp, ```python, ```java, etc.). Put every statement on its own line, preserve logical indentation and braces, and keep code separate from the question text and explanation. If the supplied question has code flattened onto one line, reformat it into a readable multi-line code block without changing any characters or logic. Put output/prediction prompts such as What is printed? on a separate line after the code block. Do not put the code block inside a heading or list item.",
        "For technical answers, use useful subheadings such as Meaning, Working, Components/Layers, Steps, Example, Advantages and Conclusion only when relevant. Explain each point in complete, understandable sentences; do not output just keywords. Keep terminology accurate and match the selected language throughout.",
        "Use a Mermaid fenced diagram only when the question explicitly asks for a diagram or a diagram materially improves understanding. Write valid Mermaid syntax with every statement on its own line. Never write placeholders such as Diagram (placeholder), [diagram], image placeholder, or Markdown image links. If a diagram cannot be expressed clearly, explain it as a simple text flow instead.",
        "Do not wrap the response in an outer code block. Do not add a generic intro, batch title, provider name, tool status, or unrelated recap. End each answer with a short takeaway only when useful.",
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
    const status = Number(error.status);
    const message = status === 429 || status === 503 ? "AI providers are temporarily unavailable or rate-limited. Please try again shortly." : "Could not generate answers. Please try again.";
    if (res.headersSent) {
      if (!res.destroyed && !res.writableEnded) {
        res.write("event: failure\n");
        res.write("data: " + JSON.stringify({ error: message }) + "\n\n");
        return res.end();
      }
      return;
    }
    return res.status(status === 429 || status === 503 ? 503 : 500).json({ error: message });
  }
}
