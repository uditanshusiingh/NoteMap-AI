import test from "node:test";
import assert from "node:assert/strict";
import { calculateNextReview, searchWorkspace, normalizeDailyGoal } from "../lib/learning-utils.js";

test("spaced repetition schedules a first good review for tomorrow", () => {
  const now = new Date("2026-12-04T00:00:00.000Z");
  const result = calculateNextReview({}, "good", now);
  assert.equal(result.intervalDays, 1);
  assert.equal(result.repetitions, 1);
  assert.equal(result.nextReviewAt, "2026-12-05T00:00:00.000Z");
});

test("again resets repetitions and reduces ease without going below floor", () => {
  const result = calculateNextReview({ repetitions: 5, intervalDays: 20, easeFactor: 1.35 }, "again", new Date("2026-12-04T00:00:00.000Z"));
  assert.equal(result.repetitions, 0);
  assert.equal(result.intervalDays, 1);
  assert.equal(result.easeFactor, 1.3);
});

test("easy increases interval and ease factor", () => {
  const result = calculateNextReview({ repetitions: 2, intervalDays: 3, easeFactor: 2.5 }, "easy", new Date("2026-12-04T00:00:00.000Z"));
  assert.equal(result.intervalDays, 9);
  assert.equal(result.easeFactor, 2.65);
});

test("invalid review ratings are rejected", () => {
  assert.throws(() => calculateNextReview({}, "maybe"), /Invalid review rating/);
});

test("workspace search searches across notes, cards and bookmarks", () => {
  const results = searchWorkspace({
    notes: [{ id: "n1", title: "JavaScript Closures", markdown: "Lexical scope" }],
    flashcards: [{ id: "f1", front: "What is a closure?", back: "A function with lexical scope" }],
    bookmarks: [{ id: "b1", title: "React hooks" }]
  }, "lexical");
  assert.equal(results.length, 2);
  assert.deepEqual(results.map(item => item.collection), ["notes", "flashcards"]);
});

test("workspace search returns no results for an empty query", () => {
  assert.deepEqual(searchWorkspace({ notes: [{ id: "n1", title: "hello" }] }, "  "), []);
});

test("daily study goal accepts bounded integer minutes", () => {
  assert.equal(normalizeDailyGoal(60), 60);
  assert.equal(normalizeDailyGoal("90"), 90);
});
test("daily study goal rejects invalid values", () => {
  for (const value of [0, 9, 601, 10.5, "abc", null]) {
    assert.throws(() => normalizeDailyGoal(value), /between 10 and 600/);
  }
});
