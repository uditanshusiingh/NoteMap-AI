import test from "node:test";
import assert from "node:assert/strict";
import { gradeQuiz } from "../lib/quiz-utils.js";

const questions = [
  { id: "q1", question: "What is 2 + 2?", correctIndex: 1 },
  { id: "q2", question: "Which is a loop?", correctIndex: 0 },
  { id: "q3", question: "What is HTML?", correctIndex: 3 }
];

test("grades selected answers and calculates accuracy", () => {
  const result = gradeQuiz(questions, { q1: 1, q2: 2, q3: 3 });
  assert.equal(result.total, 3);
  assert.equal(result.correct, 2);
  assert.equal(result.accuracy, 67);
  assert.deepEqual(result.missedQuestions, ["Which is a loop?"]);
  assert.equal(result.results[1].correct, false);
});

test("counts unanswered questions as incorrect", () => {
  const result = gradeQuiz(questions, { q1: 1 });
  assert.equal(result.correct, 1);
  assert.equal(result.missedQuestions.length, 2);
  assert.equal(result.results[1].answered, false);
});

test("handles empty or invalid quiz input safely", () => {
  assert.deepEqual(gradeQuiz([], {}), {
    total: 0, correct: 0, accuracy: 0, missedQuestions: [], results: []
  });
  const result = gradeQuiz(questions, { q1: 99, q2: -1, q3: "3" });
  assert.equal(result.correct, 0);
  assert.equal(result.missedQuestions.length, 3);
});
