import { createAIContext, generateWithFallback } from "../lib/ai-provider.js";

const LANGUAGE_RULES = {
  hinglish: "Write in natural Roman Hinglish only. Use English technical terms where appropriate. Do not use Devanagari script.",
  hindi: "Write entirely in clear Hindi using Devanagari script. Keep unavoidable technical terms, formulas, and standard acronyms in English.",
  english: "Write entirely in clear academic English. Do not mix Hindi or Hinglish."
};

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

    const prompt = `
You are an experienced university professor, examiner, and academic answer writer.

TASK
Read the complete question list below and write an answer for EVERY question, in the exact original order. Do not skip, merge, rename, or silently omit any question.

SUBJECT (if provided): ${String(subject).slice(0, 120) || "Not specified"}
MARKS PER ANSWER: ${marks}

LANGUAGE LOCK
${LANGUAGE_RULES[selectedLanguage]}
Apply this language rule to headings, explanations, examples, tables, and conclusions. Do not switch languages midway.

ANSWER DEPTH BY MARKS
- 1-2 marks: direct definition or key fact, with only essential explanation.
- 3-5 marks: definition, explanation, 3-5 important points, and a relevant example where useful.
- 6-10 marks: structured explanation, key components/steps, example, advantages or limitations where relevant, and a short conclusion.
- 11-20 marks: comprehensive exam-ready answer with introduction, detailed sections, working/steps, examples, comparison tables where useful, advantages, limitations, applications, and conclusion as appropriate.
Never pad answers with irrelevant content. Match depth to the marks.

ACCURACY AND COMPLETENESS
- Answer every question independently and completely.
- Preserve sub-question labels such as (a), (b), (i), (ii).
- If a question contains multiple parts, answer each part.
- Explain formulas and define symbols. Show calculation steps for numerical questions.
- Use correct terminology and do not invent data or assumptions.
- If essential information is missing, state the assumption clearly.
- Use Markdown only. Do not wrap the entire response in a code block.
- Use clear headings and numbered question labels.
- Use tables only when they improve comparison or readability.

DIAGRAMS AND VISUALS
- If a question is meaningfully improved by a flowchart, architecture diagram, process diagram, UML-style diagram, or labeled illustration, include a valid Mermaid diagram in a fenced \`\`\`mermaid code block.
- Prefer Mermaid flowchart, sequenceDiagram, classDiagram, or stateDiagram-v2 syntax as appropriate.
- Inside Mermaid code fences, put every Mermaid statement on its own actual line. Never type the literal characters \\n, \\r, or HTML <br> as line separators.
- Keep node labels simple and quote labels containing parentheses, colons, ampersands, or punctuation, for example: A[\"Android Runtime (ART/Dalvik)\"].
- Add a short explanation before or after each diagram.
- Do not add diagrams to questions where they are unnecessary.
- For every answer where a labeled illustration would materially improve understanding, you MUST include ONE image placeholder (maximum TWO per complete response) using this exact Markdown format: ![Detailed self-contained educational image prompt](generate-image). Do not omit it for visually explainable topics such as anatomy, hardware, architecture, scientific concepts, UI concepts, or historical objects. Alt text must describe subject, components, essential labels, composition, and clean textbook style. Write the image prompt in English even when the answer language is Hindi or Hinglish.
- Use Mermaid for flowcharts, architecture, sequence, process, and UML-like diagrams. Do not invent remote image URLs; the app generates images from placeholders.
- Mermaid fences must use actual line breaks between statements, never literal backslash-n sequences.

OUTPUT STRUCTURE
Start with a short title, then answer all questions in order. Use a heading for each question, repeat the question in a concise form, then provide the answer. Finish with a brief key-points recap only if it adds value.

QUESTION PAPER
---
${questions}
---

Before responding, verify that every question and sub-question above has a corresponding answer.
`;

    const generated = await generateWithFallback(aiContext, prompt, {
      maxOutputTokens: 6000
    });

    const answerText = String(generated.text || "").trim();

    if (!answerText) {
      throw new Error("The AI provider returned an empty answer.");
    }

    return res.status(200).json({
      answers: answerText,
      provider: generated.provider,
      model: generated.model,
      marksPerAnswer: marks
    });
  } catch (error) {
    console.error("[QUESTION SOLVER] Generation failed:", error);
    return res.status(Number(error.status) || 500).json({
      error: error.message || "Could not generate answers. Please try again."
    });
  }
}
