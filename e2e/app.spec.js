import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

test.beforeEach(async ({ page }) => {
  const user = { id: "e2e-user", name: "E2E Learner", email: "e2e@example.test", plan: "free", subscriptionStatus: "inactive" };
  let workspace = { notes: [{ id: "e2e-note", title: "Revision Basics", content: "A sample note for browser tests.", subject: "Computer Science", tag: "Test", collection: "Uncategorized", color: "violet", date: "Today", createdAt: Date.now() }], collections: [], studyPlans: [], quizAttempts: [], settings: {}, dailyGoal: 60, notifications: [], revision: 0 };
  await page.route("**/api/auth", async route => {
    if (route.request().method() === "GET") {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ authenticated: true, user }) });
    } else {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, user }) });
    }
  });
  await page.route("**/api/workspace", async route => {
    if (route.request().method() === "GET") {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ workspace }) });
      return;
    }
    const body = route.request().postDataJSON() || {};
    const incoming = body.workspace || {};
    workspace = {
      ...workspace, ...incoming,
      notes: body.action === "migrate" ? [...workspace.notes, ...(incoming.notes || [])] : (incoming.notes || workspace.notes),
      revision: workspace.revision + 1
    };
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ workspace, saved: true, migrated: body.action === "migrate" }) });
  });
  const learning = { flashcards: [], bookmarks: [], knowledgeGraph: [{ id: "arrays", title: "Arrays", relatedTo: ["strings"] }, { id: "strings", title: "Strings", relatedTo: [] }], pomodoroSessions: [], calendarEvents: [], studyEvents: [], recycleBin: [], templates: [], notes: [], collections: [], studyPlans: [], quizAttempts: [] };
  await page.route("**/api/learning", async route => {
    if (route.request().method() === "GET") {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ workspace: learning, analytics: {} }) });
    } else {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ saved: true, analytics: {} }) });
    }
  });
  await page.goto("/");
});

test("main workspace navigation and settings remain usable", async ({ page }) => {
  await expect(page.locator("body")).toContainText("NoteMap");
  await page.locator(".sidebar .nav-link").filter({ hasText: "My notes" }).first().click();
  await expect(page.getByRole("heading", { name: /my notes/i })).toBeVisible();
  await page.locator(".sidebar .nav-link").filter({ hasText: "Study Planner" }).first().click();
  await expect(page.getByRole("heading", { name: /study planner/i })).toBeVisible();
  await page.locator(".sidebar .nav-link").filter({ hasText: "Settings" }).first().click();
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await expect(page.getByText("Default notes language")).toBeVisible();
});


test("notes can be bookmarked and found in Saved", async ({ page }) => {
  await page.locator(".sidebar .nav-link").filter({ hasText: "My notes" }).first().click();
  const firstCard = page.locator(".note-card").first();
  await expect(firstCard).toBeVisible();
  const title = await firstCard.locator("h4").innerText();
  await firstCard.getByRole("button", { name: "Save note" }).click();
  await page.locator(".sidebar .nav-link").filter({ hasText: "Saved" }).first().click();
  await expect(page.locator(".note-card h4").filter({ hasText: title })).toBeVisible();
});

test("Question Solver streams answers, records practice feedback, and exports a PDF", async ({ page }) => {
  const answers = "## Q1. Explain the OSI model\n\nThe OSI model has seven layers.\n\n## Q2. Explain TCP\n\nTCP is a reliable transport protocol.";
  await page.route("**/api/answer-questions", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      headers: { "Cache-Control": "no-cache" },
      body: [
        "event: start\ndata: {\"totalBatches\":1}\n\n",
        "event: progress\ndata: {\"currentBatch\":1,\"totalBatches\":1,\"status\":\"completed\"}\n\n",
        "event: complete\ndata: " + JSON.stringify({ answers }) + "\n\n"
      ].join("")
    });
  });
  await page.locator(".sidebar .nav-link").filter({ hasText: "Question Solver" }).first().click();
  await page.locator("#question-subject").fill("Computer Networks");
  await page.locator("#question-paper-text").fill("Q1. Explain the OSI model.\nQ2. Explain TCP.");
  await page.getByRole("button", { name: /generate all answers/i }).click();
  await expect(page.getByRole("heading", { name: "All answers are ready" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Q1. Explain the OSI model", exact: true })).toBeVisible();
  const pdfDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "PDF" }).click();
  const download = await pdfDownload;
  expect(download.suggestedFilename()).toMatch(/\.pdf$/i);
  const pdfPath = await download.path();
  const pdfBytes = await readFile(pdfPath);
  expect(pdfBytes.subarray(0, 4).toString("ascii")).toBe("%PDF");
  await page.getByRole("button", { name: "Need practice" }).first().click();
  await expect(page.getByText("Added to Weak Topics for revision.")).toBeVisible();
  const attempts = await page.evaluate(() => JSON.parse(localStorage.getItem("notemap-quiz-attempts") || "[]"));
  expect(attempts.some((attempt) => attempt.source === "question-solver" && attempt.topic === "Computer Networks" && attempt.correct === 0)).toBeTruthy();
});

test("Question Solver presents a useful API error instead of a blank page", async ({ page }) => {
  await page.route("**/api/answer-questions", async (route) => {
    await route.fulfill({ status: 429, contentType: "application/json", body: JSON.stringify({ error: "Too many requests. Please try again shortly." }) });
  });
  await page.locator(".sidebar .nav-link").filter({ hasText: "Question Solver" }).first().click();
  await page.locator("#question-paper-text").fill("Q1. Explain the OSI model in detail.");
  await page.getByRole("button", { name: /generate all answers/i }).click();
  await expect(page.getByRole("alert")).toContainText(/rate-limited|too many requests/i);
  await expect(page.locator("body")).not.toBeEmpty();
});

test("layout does not overflow on a narrow mobile viewport", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.reload();
  await expect(page.locator("body")).toBeVisible();
  const dimensions = await page.evaluate(() => ({ viewport: document.documentElement.clientWidth, content: document.documentElement.scrollWidth }));
  expect(dimensions.content).toBeLessThanOrEqual(dimensions.viewport + 1);
});

test("Question Solver automatically updates topic accuracy from per-question feedback", async ({ page }) => {
  const answers = "## Q1. Explain recursion\n\nRecursion is a function calling itself.\n\n## Q2. Explain iteration\n\nIteration repeats a block using loops.";
  await page.route("**/api/answer-questions", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      headers: { "Cache-Control": "no-cache" },
      body: [
        "event: start\ndata: {\"totalBatches\":1}\n\n",
        "event: progress\ndata: {\"currentBatch\":1,\"totalBatches\":1,\"status\":\"completed\"}\n\n",
        "event: complete\ndata: " + JSON.stringify({ answers }) + "\n\n"
      ].join("")
    });
  });

  await page.locator(".sidebar .nav-link").filter({ hasText: "Question Solver" }).first().click();
  await page.locator("#question-subject").fill("DSA");
  await page.locator("#question-paper-text").fill("Q1. Explain recursion.\nQ2. Explain iteration.");
  await page.getByRole("button", { name: /generate all answers/i }).click();
  await expect(page.getByRole("heading", { name: "All answers are ready" })).toBeVisible();

  const firstQuestion = page.locator("#question-answer-0");
  const secondQuestion = page.locator("#question-answer-1");
  await firstQuestion.getByRole("button", { name: "Need practice" }).click();
  await secondQuestion.getByRole("button", { name: "I understand" }).click();

  let attempts = await page.evaluate(() => JSON.parse(localStorage.getItem("notemap-quiz-attempts") || "[]"));
  let topicAttempts = attempts.filter((attempt) => attempt.source === "question-solver" && attempt.topic === "DSA");
  expect(topicAttempts).toHaveLength(2);
  expect(topicAttempts.reduce((sum, attempt) => sum + attempt.total, 0)).toBe(2);
  expect(topicAttempts.reduce((sum, attempt) => sum + attempt.correct, 0)).toBe(1);
  expect(topicAttempts.flatMap((attempt) => attempt.missedQuestions)).toContain("Q1 Explain recursion");

  // Changing an answer's self-assessment updates that question's record instead of duplicating it.
  await firstQuestion.getByRole("button", { name: "I understand" }).click();
  attempts = await page.evaluate(() => JSON.parse(localStorage.getItem("notemap-quiz-attempts") || "[]"));
  topicAttempts = attempts.filter((attempt) => attempt.source === "question-solver" && attempt.topic === "DSA");
  expect(topicAttempts).toHaveLength(2);
  expect(topicAttempts.reduce((sum, attempt) => sum + attempt.correct, 0)).toBe(2);
  expect(topicAttempts.flatMap((attempt) => attempt.missedQuestions)).toHaveLength(0);
});

test("AI practice quiz is graded and saved to topic performance", async ({ page }) => {
  await page.route("**/api/generate-quiz", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        topic: "JavaScript Closures",
        difficulty: "intermediate",
        questions: [
          { id: "q1", question: "What does a closure retain?", options: ["Only arguments", "Access to its lexical scope", "Only global variables", "The call stack"], correctIndex: 1, explanation: "A closure retains access to its lexical environment." },
          { id: "q2", question: "When is a closure created?", options: ["When a function is created", "Only on return", "At page load", "When a loop ends"], correctIndex: 0, explanation: "A function carries its lexical environment." },
          { id: "q3", question: "Which is a common use?", options: ["CSS layout", "Database indexing", "Data privacy", "Image compression"], correctIndex: 2, explanation: "Closures can encapsulate private state." },
          { id: "q4", question: "What can an inner function access?", options: ["Outer function variables", "Only constants", "No outer values", "Only parameters"], correctIndex: 0, explanation: "It can access variables in enclosing scopes." },
          { id: "q5", question: "What is lexical scope based on?", options: ["Runtime call order", "Source code nesting", "Network order", "Browser history"], correctIndex: 1, explanation: "Lexical scope follows where functions are written." }
        ]
      })
    });
  });

  await page.locator(".sidebar .nav-link").filter({ hasText: "Study Planner" }).first().click();
  await page.getByPlaceholder("e.g. JavaScript Closures, DSA Arrays").fill("JavaScript Closures");
  await page.getByRole("button", { name: /generate 5-question quiz/i }).click();
  await expect(page.getByText("Choose one answer for every question")).toBeVisible();

  const answers = [1, 0, 2, 0, 3];
  for (let index = 0; index < answers.length; index += 1) {
    await page.locator(`input[name="q${index + 1}"][value="${answers[index]}"]`).check();
  }
  await page.getByRole("button", { name: /submit answers & check score/i }).click();
  await expect(page.getByText("4/5 correct · 80%")).toBeVisible();

  const attempts = await page.evaluate(() => JSON.parse(localStorage.getItem("notemap-quiz-attempts") || "[]"));
  const saved = attempts.find((attempt) => attempt.source === "ai-quiz" && attempt.topic === "JavaScript Closures");
  expect(saved).toBeTruthy();
  expect(saved.total).toBe(5);
  expect(saved.correct).toBe(4);
  expect(saved.missedQuestions).toHaveLength(1);
});

test("rich note editor highlights selected text and restores saved versions", async ({ page }) => {
  await page.locator(".sidebar .nav-link").filter({ hasText: "My notes" }).first().click();
  const card = page.locator(".note-card").first();
  await card.getByRole("button", { name: "Edit" }).click();
  const editor = page.locator(".note-edit-form textarea");
  await editor.fill("## Revision\nRemember this concept.");
  await editor.evaluate(element => {
    const start = element.value.indexOf("Remember");
    element.setSelectionRange(start, element.value.length);
  });
  await page.getByRole("button", { name: /highlight/i }).click();
  await expect(editor).toHaveValue(/==Remember this concept\.==/);
  await page.getByRole("button", { name: /save changes/i }).click();
  await page.locator(".note-card").first().getByRole("button", { name: "Open" }).click();
  await expect(page.locator(".note-preview-content mark")).toHaveText("Remember this concept.");
  await page.getByRole("button", { name: "Close note preview" }).click();
  await page.locator(".note-card").first().getByRole("button", { name: "Edit" }).click();
  await editor.fill("## New revision\nUpdated content.");
  await page.getByRole("button", { name: /save changes/i }).click();
  await page.locator(".note-card").first().getByRole("button", { name: "Edit" }).click();
  await expect(page.locator(".note-version-history")).toContainText("1 saved versions");
  await expect(page.locator(".note-version-history button")).toHaveCount(1);
});

test("Learning Hub renders connected concepts as a visual knowledge graph", async ({ page }) => {
  await page.locator(".sidebar .nav-link").filter({ hasText: "Learning Hub" }).first().click();
  await page.getByRole("button", { name: "Knowledge graph" }).click();
  await expect(page.locator(".learning-graph-canvas svg")).toBeVisible();
  await expect(page.locator(".learning-graph-edge")).toHaveCount(1);
  await expect(page.locator(".learning-node-grid")).toContainText("Arrays");
  await expect(page.locator(".learning-node-grid")).toContainText("Strings");
});
