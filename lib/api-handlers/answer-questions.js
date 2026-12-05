import { createAIContext, generateWithFallback } from "../ai-provider.js";
import { enforceRateLimit, enforceRequestBodySize, setApiSecurityHeaders } from "../rate-limit.js";
import { requireAuthenticatedFeature } from "../plan-limits.js";
import { buildQuestionBatches } from "../question-paper.js";

const LANGUAGE_RULES = {
  hinglish: "Write in natural Roman Hinglish only. Use English technical terms where appropriate. Do not use Devanagari script.",
  hindi: "Write entirely in clear Hindi using Devanagari script. Keep unavoidable technical terms, formulas, and standard acronyms in English.",
  english: "Write entirely in clear academic English. Do not mix Hindi or Hinglish."
};

function splitIntoBatches(text, maxChars = 4000) {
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

  if (!enforceRequestBodySize(req, res, 160_000)) return;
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

    if (questions.length > 120000) {
      return res.status(413).json({ error: "This question paper is exceptionally large (over 120,000 characters). Please upload it in separate parts." });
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

    const batches = buildQuestionBatches(questions, { defaultMarks: marks, detectMarks: detectQuestionMarks, maxQuestions: 3, maxChars: 6500 });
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
        "QUESTION-BY-QUESTION MARK ALLOCATION (mandatory): The following batch includes a marks value for EACH question. Use that exact value for that question; do not apply one shared marks value to the whole batch. If a question has no explicit marks, use the default value.",
        "Marks allocation: " + batches[index].questions.map((question, questionIndex) => {
          const label = question.match(/^\\s*(?:(?:question|ques|q)\\s*\\.?\\s*)?\\d{1,3}\\s*[.)\\]:-]/i)?.[0]?.trim() || "Question " + (questionIndex + 1);
          return label + " = " + batches[index].marks[questionIndex] + " marks";
        }).join("; "),
        detectQuestionMarks
          ? "QUESTION-WISE MARKS: Detect explicit marks written beside each question (examples: [10 marks], (5 marks), 10M, 5 marks). Use that question-specific value instead of the default. If no marks are stated for a question, use the default of " + marks + ". Never infer a different mark value without an explicit label."
          : "QUESTION-WISE MARKS: Ignore any marks written beside individual questions and use the default of " + marks + " for every answer.",
        "LANGUAGE LOCK: " + LANGUAGE_RULES[selectedLanguage],
        "STRICT ANSWER LENGTH BY MARKS (mandatory for EACH question independently): 1-2 marks: about 30-60 words, concise definition/key facts. 3-5 marks: about 100-160 words with explanation and relevant points. 6-8 marks: about 180-260 words with structured explanation and example. 9-10 marks: about 250-350 words with steps/details and example. 11-15 marks: about 350-500 words with subheadings, examples and limitations. 16-20 marks: about 500-650 words with comprehensive exam-ready coverage. These are guidance ranges, not hard truncation limits; answer all sub-parts and prioritize correctness over padding.",
        "Preserve the exact original question and sub-question labels. Start every main answer with a level-2 Markdown heading using its original label and a short accurate title (example: ## Q1. Explain the OSI model). Keep all sub-parts under that question heading; never create a new Q-number for examples or numbered answer steps. Answer the actual question directly before adding background. Do not skip any requested part. Explain formulas with symbols and numerical steps. Do not invent facts or data; state assumptions when needed.",
        "FORMAT RULES (important): Use valid Markdown with real line breaks between every heading, paragraph, list item and table row. Prefer short paragraphs and numbered/bulleted lists. DO NOT use Markdown tables for descriptive explanations, architecture layers, advantages/disadvantages or comparisons; present those as clearly labeled numbered points instead. Use a table only for compact data that genuinely needs columns, and then put the header, separator and EVERY row on its own separate line. Never join table rows together.",
        "CODE FORMATTING RULES (mandatory): Whenever a question contains source code or your answer includes code, NEVER place code inside a normal paragraph or inline code. Put the complete snippet in a fenced Markdown code block with the correct language tag (```javascript, ```cpp, ```python, ```java, etc.). Put every statement on its own line, preserve logical indentation and braces, and keep code separate from the question text and explanation. If the supplied question has code flattened onto one line, reformat it into a readable multi-line code block without changing any characters or logic. Put output/prediction prompts such as What is printed? on a separate line after the code block. Do not put the code block inside a heading or list item.",
        "For technical answers, use useful subheadings such as Meaning, Working, Components/Layers, Steps, Example, Advantages and Conclusion only when relevant. Explain each point in complete, understandable sentences; do not output just keywords. Keep terminology accurate and match the selected language throughout.",
        "Use a Mermaid fenced diagram only when the question explicitly asks for a diagram or a diagram materially improves understanding. Write valid Mermaid syntax with every statement on its own line. Never write placeholders such as Diagram (placeholder), [diagram], image placeholder, or Markdown image links. If a diagram cannot be expressed clearly, explain it as a simple text flow instead.",
        "Do not wrap the response in an outer code block. Do not add a generic intro, batch title, provider name, tool status, or unrelated recap. End each answer with a short takeaway only when useful.",
        "Start with the original question labels. Do not add a batch title or recap.",
        "QUESTION PAPER BATCH " + (index + 1) + " OF " + batches.length + ":\n---\n" + batches[index].questions.map((question, questionIndex) => "ASSIGNED MARKS: " + batches[index].marks[questionIndex] + "\n" + question).join("\n\n") + "\n---",
        "Before finishing, count the questions in this batch and verify there is exactly one complete answer for every question, in the original order. Never stop after the first question. Never omit a question to save tokens."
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
