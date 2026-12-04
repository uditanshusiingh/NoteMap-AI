import test from "node:test";
import assert from "node:assert/strict";
import generateHandler from "../lib/api-handlers/generate.js";
import answerHandler from "../lib/api-handlers/answer-questions.js";
import imageHandler from "../lib/api-handlers/generate-image.js";

function responseMock() {
  return {
    statusCode: 200, headers: {}, body: null,
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
}
const request = (method, body = {}) => ({ method, body, headers: { "x-real-ip": "198.51.100.25" } });

for (const [name, handler] of [["notes", generateHandler], ["questions", answerHandler], ["image", imageHandler]]) {
  test(name + " endpoint rejects unsupported HTTP methods and sets security headers", async () => {
    const res = responseMock();
    await handler(request("GET"), res);
    assert.equal(res.statusCode, 405);
    assert.equal(res.headers.allow, "POST");
    assert.equal(res.headers["cache-control"], "no-store");
    assert.equal(res.headers["x-content-type-options"], "nosniff");
    assert.equal(res.headers["x-frame-options"], "DENY");
    assert.equal(res.headers["referrer-policy"], "strict-origin-when-cross-origin");
  });
}

test("Question Solver requires an authenticated session before processing AI input", async () => {
  const originalSecret = process.env.AUTH_JWT_SECRET;
  process.env.AUTH_JWT_SECRET = "test-only-secret-with-at-least-32-characters";
  try {
    const res = responseMock();
    await answerHandler(request("POST", { questions: "short" }), res);
    assert.equal(res.statusCode, 401);
    assert.equal(res.body.code, "AUTHENTICATION_REQUIRED");
  } finally {
    if (originalSecret === undefined) delete process.env.AUTH_JWT_SECRET;
    else process.env.AUTH_JWT_SECRET = originalSecret;
  }
});

test("Question Solver rejects oversized request bodies before AI provider access", async () => {
  const res = responseMock();
  await answerHandler(request("POST", { questions: "x".repeat(40_100) }), res);
  assert.equal(res.statusCode, 413);
  assert.match(res.body.error, /too large/i);
});
