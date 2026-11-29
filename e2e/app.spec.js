import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

test.beforeEach(async ({ page }) => {
  await page.goto("/");
});

test("main workspace navigation and settings remain usable", async ({ page }) => {
  await expect(page.locator("body")).toContainText("NoteMap");
  await page.locator(".sidebar").getByRole("button", { name: "My notes", exact: true }).click();
  await expect(page.getByRole("heading", { name: /my notes/i })).toBeVisible();
  await page.locator(".sidebar").getByRole("button", { name: "Study Planner", exact: true }).click();
  await expect(page.getByRole("heading", { name: /study planner/i })).toBeVisible();
  await page.locator(".sidebar").getByRole("button", { name: "Settings", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible();
  await expect(page.getByText("Default notes language")).toBeVisible();
});


test("notes can be bookmarked and found in Saved", async ({ page }) => {
  await page.getByRole("button", { name: "My notes", exact: true }).click();
  const firstCard = page.locator(".note-card").first();
  await expect(firstCard).toBeVisible();
  const title = await firstCard.locator("h4").innerText();
  await firstCard.getByRole("button", { name: "Save note" }).click();
  await page.locator(".sidebar").getByRole("button", { name: "Saved", exact: true }).click();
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
  await page.locator(".sidebar").getByRole("button", { name: "Question Solver", exact: true }).click();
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
  await page.locator(".sidebar").getByRole("button", { name: "Question Solver", exact: true }).click();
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
