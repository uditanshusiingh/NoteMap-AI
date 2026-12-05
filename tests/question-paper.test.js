import test from "node:test";
import assert from "node:assert/strict";
import { buildQuestionBatches, detectQuestionMarks, extractQuestionBlocks } from "../lib/question-paper.js";

test("extracts every numbered question without merging adjacent questions", () => {
  const input = "1. Define OS.\nExplain briefly.\n2) Explain process scheduling.\n3. What is a thread?";
  const questions = extractQuestionBlocks(input);
  assert.equal(questions.length, 3);
  assert.match(questions[0], /Explain briefly/);
  assert.match(questions[2], /thread/);
});

test("groups all questions into bounded batches without dropping any", () => {
  const input = Array.from({ length: 25 }, (_, i) => String(i + 1) + ". Explain concept " + (i + 1) + ".").join("\n");
  const batches = buildQuestionBatches(input, { maxQuestions: 3 });
  assert.equal(batches.reduce((sum, batch) => sum + batch.questions.length, 0), 25);
  assert.equal(batches.length, 9);
});

test("detects marks per question and respects the default", () => {
  assert.equal(detectQuestionMarks("Q1. Define OS (2 marks)", 5, true), 2);
  assert.equal(detectQuestionMarks("Q2. Explain scheduling [10 marks]", 5, true), 10);
  assert.equal(detectQuestionMarks("Q3. Explain threads", 5, true), 5);
  assert.equal(detectQuestionMarks("Q4. Explain threads (10 marks)", 5, false), 5);
});
