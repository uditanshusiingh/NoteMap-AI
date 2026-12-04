import test from "node:test";
import assert from "node:assert/strict";
import generateFlashcards from "../lib/api-handlers/generate-flashcards.js";

function responseMock() {
  return { statusCode: 200, headers: {}, body: null,
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
}
test("AI flashcard endpoint rejects unsupported methods and sets security headers", async () => {
  const res = responseMock();
  await generateFlashcards({ method: "GET", headers: { "x-real-ip": "198.51.100.28" } }, res);
  assert.equal(res.statusCode, 405);
  assert.equal(res.headers.allow, "POST");
  assert.equal(res.headers["cache-control"], "no-store");
  assert.equal(res.headers["x-frame-options"], "DENY");
});
