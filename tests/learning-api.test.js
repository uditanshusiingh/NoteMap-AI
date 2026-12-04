import test from "node:test";
import assert from "node:assert/strict";
import learningHandler from "../lib/api-handlers/learning.js";

function responseMock() {
  return { statusCode: 200, headers: {}, body: null,
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
}
const request = (method, body = {}) => ({ method, body, query: {}, headers: { "x-real-ip": "198.51.100.27" } });

test("learning API sets security headers and rejects unsupported methods", async () => {
  const res = responseMock();
  await learningHandler(request("PATCH"), res);
  assert.equal(res.statusCode, 405);
  assert.equal(res.headers.allow, "GET, POST");
  assert.equal(res.headers["cache-control"], "no-store");
  assert.equal(res.headers["x-content-type-options"], "nosniff");
  assert.equal(res.headers["x-frame-options"], "DENY");
});

test("learning API requires a verified account session", async () => {
  const previous = process.env.AUTH_JWT_SECRET;
  process.env.AUTH_JWT_SECRET = "test-only-secret-with-at-least-32-characters";
  try {
    const res = responseMock();
    await learningHandler(request("GET"), res);
    assert.equal(res.statusCode, 401);
    assert.equal(res.body.code, "AUTHENTICATION_REQUIRED");
  } finally {
    if (previous === undefined) delete process.env.AUTH_JWT_SECRET;
    else process.env.AUTH_JWT_SECRET = previous;
  }
});

test("learning API rejects oversized mutation bodies before database access", async () => {
  const res = responseMock();
  await learningHandler(request("POST", { action: "search", query: "x".repeat(130_000) }), res);
  assert.equal(res.statusCode, 413);
  assert.match(res.body.error, /too large/i);
});
