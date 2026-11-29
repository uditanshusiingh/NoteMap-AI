import test from "node:test";
import assert from "node:assert/strict";
import { summarizeQuizPerformance } from "../lib/quiz-analytics.js";

test("aggregates attempts with weighted accuracy for matching topic names", () => {
  const result = summarizeQuizPerformance([
    { topic: "React", total: 10, correct: 5, missedQuestions: ["Q2", "Q4"] },
    { topic: "react ", total: 20, correct: 18, missedQuestions: ["Q7"] }
  ]);
  assert.equal(result.length, 1);
  assert.equal(result[0].topic, "React");
  assert.equal(result[0].attempts, 2);
  assert.equal(result[0].accuracy, 77);
  assert.equal(result[0].missedQuestionCount, 3);
});

test("ignores invalid attempts and empty topics", () => {
  const result = summarizeQuizPerformance([
    { topic: " ", total: 5, correct: 2 }, { topic: "DSA", total: 0, correct: 0 },
    { topic: "DSA", total: 5, correct: 8 }, { topic: "Networks", total: 4, correct: 3 }
  ]);
  assert.deepEqual(result.map((item) => item.topic), ["Networks"]);
  assert.equal(result[0].accuracy, 75);
});

test("orders lower-accuracy topics first", () => {
  const result = summarizeQuizPerformance([
    { topic: "Strong", total: 10, correct: 9 }, { topic: "Weak", total: 10, correct: 3 }
  ]);
  assert.deepEqual(result.map((item) => item.topic), ["Weak", "Strong"]);
});
