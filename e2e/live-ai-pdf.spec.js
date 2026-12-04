import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

test.beforeEach(async ({ page }) => {
  const user = { id: "e2e-user", name: "E2E Learner", email: "e2e@example.test", plan: "free", subscriptionStatus: "inactive" };
  let workspace = { notes: [], collections: [], studyPlans: [], quizAttempts: [], settings: {}, dailyGoal: 60, notifications: [], revision: 0 };
  await page.route("**/api/auth", async route => {
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ authenticated: true, user }) });
  });
  await page.route("**/api/workspace", async route => {
    if (route.request().method() === "GET") {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ workspace }) });
      return;
    }
    const body = route.request().postDataJSON() || {};
    workspace = { ...workspace, ...(body.workspace || {}), revision: workspace.revision + 1 };
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ workspace, saved: true, migrated: body.action === "migrate" }) });
  });
});

test("live Question Solver output can be exported as a valid PDF", async ({ page }) => {
  test.skip(process.env.RUN_LIVE_AI_TESTS !== "1" || !process.env.NOTEMAP_BASE_URL, "Live AI/PDF check is opt-in and requires a deployed URL.");
  await page.goto("/");
  await page.locator(".sidebar .nav-link").filter({ hasText: "Question Solver" }).first().click();
  await page.locator("#question-subject").fill("Computer Networks");
  await page.locator("#question-paper-text").fill("Q1. Explain the OSI model and describe the responsibility of each of its seven layers.");
  await page.getByRole("button", { name: /generate all answers/i }).click();
  await expect(page.getByRole("heading", { name: "All answers are ready" })).toBeVisible({ timeout: 300000 });
  const pdfDownload = page.waitForEvent("download", { timeout: 90000 });
  await page.getByRole("button", { name: "PDF" }).click();
  const download = await pdfDownload;
  expect(download.suggestedFilename()).toMatch(/\.pdf$/i);
  const pdfPath = await download.path();
  const pdfBytes = await readFile(pdfPath);
  expect(pdfBytes.subarray(0, 4).toString("ascii")).toBe("%PDF");
  expect(pdfBytes.length).toBeGreaterThan(1000);
});

test("production Mermaid diagrams render into SVG in Question Solver output", async ({ page }) => {
  await page.route("**/api/answer-questions", async (route) => {
    const answers = [
      "## Q1. User login flow",
      "",
      "```mermaid",
      "flowchart TD",
      "  A[Start] --> B{Credentials valid?}",
      "  B -->|Yes| C[Dashboard]",
      "  B -->|No| D[Show error]",
      "  D --> B",
      "```"
    ].join("\n");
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

  await page.goto("/");
  await page.locator(".sidebar .nav-link").filter({ hasText: "Question Solver" }).first().click();
  await page.locator("#question-paper-text").fill("Q1. Draw a user login flowchart.");
  await page.getByRole("button", { name: /generate all answers/i }).click();
  await expect(page.getByRole("heading", { name: "All answers are ready" })).toBeVisible();
  const diagram = page.locator(".mermaid-diagram");
  await expect(diagram.locator("svg")).toBeVisible({ timeout: 45000 });
  await expect(diagram.locator("svg .node")).toHaveCount(4);
  await expect(page.locator(".diagram-error")).toHaveCount(0);
});
