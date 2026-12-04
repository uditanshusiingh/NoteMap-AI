import test from "node:test";
import assert from "node:assert/strict";
import { createAIContext, generateWithFallback } from "../lib/ai-provider.js";

const ENV_KEYS = [
  "AI_PROVIDER_ORDER",
  "GROQ_API_KEY",
  "GROQ_MODELS",
  "GROQ_MODEL",
  "GEMINI_API_KEY",
  "GEMINI_MODELS",
  "GEMINI_MODEL"
];

function withEnv(values, run) {
  const previous = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of ENV_KEYS) {
    if (Object.hasOwn(values, key)) process.env[key] = values[key];
    else delete process.env[key];
  }
  return Promise.resolve()
    .then(run)
    .finally(() => {
      for (const key of ENV_KEYS) {
        if (previous[key] === undefined) delete process.env[key];
        else process.env[key] = previous[key];
      }
    });
}

function jsonResponse(status, payload, headers = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json", ...headers }
  });
}

test("Groq lower-load model is the default primary model", async () => {
  await withEnv({ GROQ_API_KEY: "test-key", AI_PROVIDER_ORDER: "groq" }, async () => {
    const context = createAIContext();
    assert.equal(context.providers[0].models[0], "qwen/qwen3.8-27b");
  });
});

test("Groq model-specific 429 advances to the next model", async () => {
  await withEnv({
    GROQ_API_KEY: "test-key",
    GROQ_MODELS: "qwen/qwen3.8-27b,openai/gpt-oss-20b",
    AI_PROVIDER_ORDER: "groq"
  }, async () => {
    const originalFetch = globalThis.fetch;
    const attemptedModels = [];
    globalThis.fetch = async (_url, options) => {
      const body = JSON.parse(options.body);
      attemptedModels.push(body.model);
      if (body.model === "qwen/qwen3.8-27b") {
        return jsonResponse(429, { error: { message: "TPM rate limit reached" } });
      }
      return jsonResponse(200, { choices: [{ message: { content: "Generated notes" } }] });
    };

    try {
      const result = await generateWithFallback(createAIContext(), "prompt");
      assert.equal(result.text, "Generated notes");
      assert.deepEqual(attemptedModels, ["qwen/qwen3.8-27b", "openai/gpt-oss-20b"]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

test("failed provider falls through to the next configured provider", async () => {
  await withEnv({
    GROQ_API_KEY: "groq-key",
    GEMINI_API_KEY: "gemini-key",
    AI_PROVIDER_ORDER: "groq,gemini",
    GROQ_MODELS: "openai/gpt-oss-20b",
    GEMINI_MODELS: "gemini-test-model"
  }, async () => {
    const originalFetch = globalThis.fetch;
    const attempted = [];
    globalThis.fetch = async (url, options) => {
      attempted.push(String(url));
      if (String(url).startsWith("https://api.groq.com/")) {
        return jsonResponse(503, { error: { message: "temporarily unavailable" } });
      }
      return jsonResponse(200, { choices: [{ message: { content: "Gemini fallback notes" } }] });
    };

    try {
      const result = await generateWithFallback(createAIContext(), "prompt");
      assert.equal(result.provider, "gemini");
      assert.equal(result.text, "Gemini fallback notes");
      assert.equal(attempted.length, 2);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
