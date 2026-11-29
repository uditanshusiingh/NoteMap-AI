import test from "node:test";
import assert from "node:assert/strict";
import { enforceRateLimit } from "../lib/rate-limit.js";

function createResponse() {
  return {
    headers: {},
    statusCode: 200,
    body: null,
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
}

test("allows requests up to the configured local window limit", async () => {
  const req = { headers: { "x-real-ip": "192.0.2.40" } };
  const first = createResponse();
  const second = createResponse();
  assert.equal(await enforceRateLimit(req, first, { scope: "unit-allow", limit: 2 }), true);
  assert.equal(await enforceRateLimit(req, second, { scope: "unit-allow", limit: 2 }), true);
  assert.equal(first.headers["X-RateLimit-Limit"], "2");
  assert.equal(second.headers["X-RateLimit-Remaining"], "0");
});

test("rejects requests beyond the configured local window limit", async () => {
  const req = { headers: { "x-real-ip": "192.0.2.41" } };
  const options = { scope: "unit-block", limit: 1 };
  assert.equal(await enforceRateLimit(req, createResponse(), options), true);
  const response = createResponse();
  assert.equal(await enforceRateLimit(req, response, options), false);
  assert.equal(response.statusCode, 429);
  assert.match(response.body.error, /Too many requests/i);
  assert.ok(Number(response.headers["Retry-After"]) > 0);
});
