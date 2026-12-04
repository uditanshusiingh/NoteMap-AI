import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import proHandler from "../lib/api-handlers/pro.js";

function responseMock() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
}

function request(method, url, query = {}) {
  return { method, url, query, headers: { "x-real-ip": "198.51.100.25" } };
}

test("shared Pro router dispatches payment verification and preserves POST-only contract", async () => {
  const res = responseMock();
  await proHandler(request("GET", "/api/pro?action=verify", { action: "verify" }), res);
  assert.equal(res.statusCode, 405);
  assert.equal(res.headers.allow, "POST");
  assert.equal(res.headers["cache-control"], "no-store");
  assert.equal(res.headers["x-content-type-options"], "nosniff");
});

test("shared Pro router rejects unknown actions", async () => {
  const res = responseMock();
  await proHandler(request("GET", "/api/pro?action=unknown", { action: "unknown" }), res);
  assert.equal(res.statusCode, 404);
  assert.match(res.body.error, /unknown pro api action/i);
});

test("legacy Pro payment URLs rewrite to the consolidated API function", async () => {
  const config = JSON.parse(await readFile(new URL("../vercel.json", import.meta.url), "utf8"));
  assert.deepEqual(config.rewrites, [
    { source: "/api/pro-checkout", destination: "/api/index?route=pro&action=checkout" },
    { source: "/api/pro-verify", destination: "/api/index?route=pro&action=verify" },
    { source: "/api/:path*", destination: "/api/index?route=:path*" }
  ]);
});
