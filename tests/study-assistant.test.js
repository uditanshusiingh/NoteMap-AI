import test from "node:test";
import assert from "node:assert/strict";
import studyAssistant from "../lib/api-handlers/study-assistant.js";

test("study assistant endpoint rejects unsupported methods", async () => {
  const res = { statusCode: 200, headers: {}, setHeader(name,value){this.headers[name.toLowerCase()]=value;}, status(code){this.statusCode=code;return this;}, json(body){this.body=body;return this;} };
  await studyAssistant({ method: "GET", headers: { "x-real-ip": "198.51.100.29" } }, res);
  assert.equal(res.statusCode, 405);
  assert.equal(res.headers.allow, "POST");
  assert.equal(res.headers["cache-control"], "no-store");
});
