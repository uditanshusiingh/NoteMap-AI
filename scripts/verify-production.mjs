const base = String(process.env.NOTEMAP_BASE_URL || "").trim().replace(/\/$/, "");
if (!base) {
  console.error("Set NOTEMAP_BASE_URL to the exact deployed NoteMap AI URL.");
  process.exit(2);
}
const liveAI = process.env.RUN_LIVE_AI_TESTS === "1";
const failures = [];
const warnings = [];
const results = [];
async function check(label, run) {
  try { const detail = await run(); results.push({ label, status: "PASS", detail: detail || "" }); }
  catch (error) {
    const status = error.warning ? "WARN" : "FAIL";
    if (error.warning) warnings.push(label);
    else failures.push(label);
    results.push({ label, status, detail: error.message });
  }
}
async function request(path, options) {
  return fetch(base + path, { redirect: "manual", ...options });
}

await check("Production homepage responds", async () => {
  const response = await request("/");
  if (!response.ok) throw new Error("HTTP " + response.status);
  return "HTTP " + response.status;
});
await check("API routes reject unsupported methods", async () => {
  for (const path of ["/api/generate", "/api/answer-questions", "/api/generate-image", "/api/generate-quiz"]) {
    const response = await request(path, { method: "GET" });
    if (response.status !== 405) throw new Error(path + " returned HTTP " + response.status + " instead of 405");
  }
  return "All four AI routes return 405 for GET";
});
await check("Question Solver requires an authenticated account", async () => {
  const response = await request("/api/answer-questions", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ questions: "x" })
  });
  if (response.status !== 401 && response.status !== 429) throw new Error("Expected 401 (or a rate-limit 429), got HTTP " + response.status);
  const data = await response.json().catch(() => ({}));
  if (response.status === 401 && !data.error) throw new Error("Authentication response has no safe error message");
  return "Authentication guard returned HTTP " + response.status;
});
await check("Practice Quiz requires an authenticated account", async () => {
  const response = await request("/api/generate-quiz", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ topic: "x", count: 5 })
  });
  if (response.status !== 401 && response.status !== 429) throw new Error("Expected 401 (or a rate-limit 429), got HTTP " + response.status);
  return "Authentication guard returned HTTP " + response.status;
});
await check("API security headers are present", async () => {
  const response = await request("/api/answer-questions", { method: "GET" });
  const required = ["x-content-type-options", "cache-control", "referrer-policy"];
  const missing = required.filter((name) => !response.headers.get(name));
  if (missing.length) throw new Error("Missing headers: " + missing.join(", "));
  return "nosniff, no-store and referrer policy present";
});

if (liveAI) {
  const transcript = "The OSI model is a conceptual framework used to understand network communication. It has seven layers: physical, data link, network, transport, session, presentation, and application. Each layer provides services to the layer above it and communicates with its peer layer on another system.";
  await check("Live AI note generation", async () => {
    const response = await request("/api/generate", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ transcript, subject: "Computer Networks", language: "english", mode: "detailed" })
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || typeof data.notes !== "string" || data.notes.length < 100) throw new Error("HTTP " + response.status + ": " + (data.error || "No substantive notes returned"));
    return data.notes.length + " characters returned";
  });
  await check("Live Question Solver", async () => {
    const response = await request("/api/answer-questions", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ questions: "Q1. Explain the seven layers of the OSI model.\n\nQ2. What is the role of the transport layer?", marksPerAnswer: 5, language: "english", subject: "Computer Networks" })
    });
    if (!response.ok) throw new Error("HTTP " + response.status + ": " + (await response.text()).slice(0, 300));
    const body = await response.text();
    if (!body.includes("event: complete") || !body.includes("Q1")) throw new Error("Stream did not contain completed question answers");
    return "SSE completion received";
  });
  await check("Live image generation", async () => {
    const response = await request("/api/generate-image", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: "A simple educational diagram showing the seven OSI networking layers stacked vertically, with short labels." })
    });
    const data = await response.json().catch(() => ({}));
    if (response.status === 503 && /temporarily rate-limited/i.test(data.error || "")) {
      const warning = new Error("Gemini image provider returned HTTP 429 (RESOURCE_EXHAUSTED), surfaced by the app as HTTP 503. Check this model's project quota, usage tier, and billing in Google AI Studio; the image was not generated.");
      warning.warning = true;
      throw warning;
    }
    if (!response.ok || typeof data.image !== "string" || data.image.length < 1000) throw new Error("HTTP " + response.status + ": " + (data.error || "No image payload returned"));
    return "Image payload returned (" + data.image.length + " base64 characters)";
  });
} else {
  results.push({ label: "Live AI provider tests", status: "SKIP", detail: "Set RUN_LIVE_AI_TESTS=1 to make real provider calls (may incur provider usage)." });
}

for (const result of results) console.log("[" + result.status + "] " + result.label + (result.detail ? " — " + result.detail : ""));
if (warnings.length) console.warn("Warnings (verification continued): " + warnings.join(", "));
if (failures.length) {
  console.error("Failed checks: " + failures.join(", "));
  process.exit(1);
}
