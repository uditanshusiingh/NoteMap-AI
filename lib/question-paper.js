const QUESTION_START = /^\\s*(?:(?:question|ques|q)\\s*\\.?\\s*)?(\\d{1,3})\\s*[.)\\]:-]\\s*/i;

export function extractQuestionBlocks(text) {
  const lines = String(text || "").replace(/\\r/g, "").split("\\n");
  const blocks = [];
  let current = [];
  for (const line of lines) {
    if (QUESTION_START.test(line) && current.some((item) => item.trim())) {
      blocks.push(current.join("\\n").trim());
      current = [];
    }
    if (line.trim()) current.push(line.trim());
  }
  if (current.length) blocks.push(current.join("\\n").trim());
  return blocks.filter(Boolean);
}

export function detectQuestionMarks(question, defaultMarks = 5, enabled = true) {
  if (!enabled) return defaultMarks;
  const matches = [...String(question || "").matchAll(/(?:\\(|\\[)\\s*(\\d{1,2})\\s*(?:marks?|m)\\s*(?:\\)|\\])|\\b(\\d{1,2})\\s*(?:marks?|m)\\b/gi)];
  if (!matches.length) return defaultMarks;
  const value = Number(matches[0][1] || matches[0][2]);
  return Number.isInteger(value) && value >= 1 && value <= 20 ? value : defaultMarks;
}

export function buildQuestionBatches(text, { defaultMarks = 5, detectMarks = true, maxQuestions = 3, maxChars = 6500 } = {}) {
  const questions = extractQuestionBlocks(text);
  if (!questions.length) {
    const normalized = String(text || "").trim();
    if (!normalized) return [];
    const chunks = [];
    for (let offset = 0; offset < normalized.length; offset += maxChars) {
      chunks.push({ questions: [normalized.slice(offset, offset + maxChars)], marks: [defaultMarks] });
    }
    return chunks;
  }

  const batches = [];
  let currentQuestions = [];
  let currentLength = 0;
  for (const question of questions) {
    if (currentQuestions.length && (currentQuestions.length >= maxQuestions || currentLength + question.length > maxChars)) {
      batches.push({
        questions: currentQuestions,
        marks: currentQuestions.map((item) => detectQuestionMarks(item, defaultMarks, detectMarks))
      });
      currentQuestions = [];
      currentLength = 0;
    }
    currentQuestions.push(question);
    currentLength += question.length;
  }
  if (currentQuestions.length) {
    batches.push({
      questions: currentQuestions,
      marks: currentQuestions.map((item) => detectQuestionMarks(item, defaultMarks, detectMarks))
    });
  }
  return batches;
}
