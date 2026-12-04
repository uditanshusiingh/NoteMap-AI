import test from "node:test";
import assert from "node:assert/strict";
import { FREE_PLAN_LIMITS } from "../lib/plan-limits.js";

test("Free plan exposes explicit daily AI feature quotas", () => {
  assert.deepEqual(FREE_PLAN_LIMITS, { notes: 5, diagrams: 3, quizzes: 3, flashcards: 10, mediaTranscriptions: 5 });
});
