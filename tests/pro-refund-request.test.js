import test from "node:test";
import assert from "node:assert/strict";
import handler from "../lib/api-handlers/pro-refund-request.js";

function response() {
  return { statusCode: 200, headers: {}, setHeader(name,value){this.headers[name.toLowerCase()]=value;}, status(code){this.statusCode=code;return this;}, json(body){this.body=body;return this;} };
}

test("payment history endpoint requires an authenticated account", async () => {
  process.env.AUTH_JWT_SECRET = "test-secret-with-at-least-32-characters-long";
  const res = response();
  await handler({ method: "GET", headers: { "x-real-ip": "198.51.100.44" } }, res);
  assert.equal(res.statusCode, 401);
  assert.match(res.body.error, /sign in/i);
});
