import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";

test("live Question Solver output can be exported as a valid PDF", async ({ page }) => {
  test.skip(process.env.RUN_LIVE_AI_TESTS !== "1" || !process.env.NOTEMAP_BASE_URL, "Live AI/PDF check is opt-in and requires a deployed URL.");
  await page.goto("/");
  await page.locator(".sidebar").getByRole("button", { name: "Question Solver", exact: true }).click();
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
