import test from "node:test";
import assert from "node:assert/strict";
import mediaJobsHandler, { getYouTubeVideoId } from "../lib/api-handlers/media-jobs.js";

function responseMock() {
  return {
    statusCode: 200, headers: {}, body: null,
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
}

test("cloud media job URL validator accepts supported public YouTube URL forms", () => {
  assert.equal(getYouTubeVideoId("https://www.youtube.com/watch?v=abcdefghijk"), "abcdefghijk");
  assert.equal(getYouTubeVideoId("https://youtu.be/abcdefghijk"), "abcdefghijk");
  assert.equal(getYouTubeVideoId("https://youtube.com/shorts/abcdefghijk"), "abcdefghijk");
  assert.equal(getYouTubeVideoId("https://m.youtube.com/embed/abcdefghijk"), "abcdefghijk");
});

test("cloud media job URL validator rejects unsafe and unsupported URLs", () => {
  assert.equal(getYouTubeVideoId("http://youtube.com/watch?v=abcdefghijk"), null);
  assert.equal(getYouTubeVideoId("https://youtube.com.evil.example/watch?v=abcdefghijk"), null);
  assert.equal(getYouTubeVideoId("https://user:pass@youtube.com/watch?v=abcdefghijk"), null);
  assert.equal(getYouTubeVideoId("https://youtube.com/watch?v=short"), null);
  assert.equal(getYouTubeVideoId("https://example.com/video"), null);
});

test("cloud media job endpoint rejects unsupported methods without touching storage", async () => {
  const res = responseMock();
  await mediaJobsHandler({ method: "PUT", headers: {} }, res);
  assert.equal(res.statusCode, 405);
  assert.equal(res.headers.allow, "GET, POST");
});

test("cloud media job status requires an authenticated account", async () => {
  const previous = process.env.AUTH_JWT_SECRET;
  process.env.AUTH_JWT_SECRET = "test-only-secret-with-at-least-32-characters";
  try {
    const res = responseMock();
    await mediaJobsHandler({
      method: "GET", url: "/api/media-jobs?jobId=00000000-0000-4000-8000-000000000000",
      query: { jobId: "00000000-0000-4000-8000-000000000000" }, headers: {}
    }, res);
    assert.equal(res.statusCode, 401);
    assert.equal(res.body.code, "AUTHENTICATION_REQUIRED");
  } finally {
    if (previous === undefined) delete process.env.AUTH_JWT_SECRET;
    else process.env.AUTH_JWT_SECRET = previous;
  }
});
