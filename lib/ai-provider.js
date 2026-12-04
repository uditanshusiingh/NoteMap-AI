// Multi-provider AI fallback for NoteMap AI.
// Providers are enabled only when their server-side API key exists.

const DEFAULT_ORDER = [
  "groq", "gemini", "cerebras", "openrouter", "deepseek", "mistral",
  "together", "sambanova", "fireworks", "anthropic", "xai"
  // OpenAI is intentionally excluded from automatic fallback because it may incur paid usage.
  // Add "openai" to AI_PROVIDER_ORDER only when OpenAI billing is configured.
];

const PROVIDERS = {
  groq: { key: "GROQ_API_KEY", baseURL: "https://api.groq.com/openai/v1", models: ["openai/gpt-oss-120b", "openai/gpt-oss-20b", "qwen/qwen3.8-27b"] },
  gemini: { key: "GEMINI_API_KEY", baseURL: "https://generativelanguage.googleapis.com/v1beta/openai", models: ["gemini-3.7-flash", "gemini-3.5-flash-lite"] },
  cerebras: { key: "CEREBRAS_API_KEY", baseURL: "https://api.cerebras.ai/v1", models: ["gpt-oss-120b", "llama3.3-70b"] },
  openrouter: { key: "OPENROUTER_API_KEY", baseURL: "https://openrouter.ai/api/v1", models: ["openrouter/free"] },
  deepseek: { key: "DEEPSEEK_API_KEY", baseURL: "https://api.deepseek.com", models: ["deepseek-chat", "deepseek-reasoner"] },
  mistral: { key: "MISTRAL_API_KEY", baseURL: "https://api.mistral.ai/v1", models: ["mistral-small-latest", "mistral-large-latest"] },
  together: { key: "TOGETHER_API_KEY", baseURL: "https://api.together.xyz/v1", models: ["meta-llama/Llama-3.3-70B-Instruct-Turbo"] },
  sambanova: { key: "SAMBANOVA_API_KEY", baseURL: "https://api.sambanova.ai/v1", models: ["Meta-Llama-3.3-70B-Instruct"] },
  fireworks: { key: "FIREWORKS_API_KEY", baseURL: "https://api.fireworks.ai/inference/v1", models: ["accounts/fireworks/models/llama-v3p3-70b-instruct"] },
  openai: { key: "OPENAI_API_KEY", baseURL: "https://api.openai.com/v1", models: ["gpt-4.1-mini", "gpt-4.1"] },
  xai: { key: "XAI_API_KEY", baseURL: "https://api.x.ai/v1", models: ["grok-3-mini", "grok-3"] },
  anthropic: { key: "ANTHROPIC_API_KEY", models: ["claude-3-7-sonnet-latest", "claude-3-5-haiku-latest"] }
};

function readModels(providerName, provider) {
  const upper = providerName.toUpperCase();
  const configured = process.env[upper + "_MODELS"] || process.env[upper + "_MODEL"];
  if (configured) return configured.split(",").map((item) => item.trim()).filter(Boolean);
  return provider.models;
}

export function createAIContext() {
  const requestedOrder = (process.env.AI_PROVIDER_ORDER || DEFAULT_ORDER.join(","))
    .split(",").map((item) => item.trim().toLowerCase()).filter((item) => PROVIDERS[item]);
  const order = [...new Set(requestedOrder)];
  const available = order.map((name) => {
    const provider = PROVIDERS[name];
    const apiKey = process.env[provider.key];
    if (!apiKey) return null;
    return { name, apiKey, baseURL: provider.baseURL, models: readModels(name, provider) };
  }).filter(Boolean);
  return { providers: available, failedProviders: new Set() };
}

function buildError(message, status, retryAfterSeconds) {
  const error = new Error(message);
  error.status = status;
  if (Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0) {
    error.retryAfterSeconds = retryAfterSeconds;
  }
  return error;
}

function getRetryAfterSeconds(response, message = "") {
  const headerValue = Number(response.headers.get("retry-after"));
  if (Number.isFinite(headerValue) && headerValue > 0) return headerValue;

  // Some providers include the reset duration only in the error message.
  const match = String(message).match(/try again in\s+(\d+(?:\.\d+)?)\s*s/i);
  return match ? Number(match[1]) : null;
}

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function callOpenAICompatible(provider, model, prompt, maxOutputTokens) {
  const headers = { "Content-Type": "application/json", Authorization: "Bearer " + provider.apiKey };
  if (provider.name === "openrouter") {
    headers["HTTP-Referer"] = process.env.APP_URL || "https://notemap-ai.vercel.app";
    headers["X-Title"] = "NoteMap AI";
  }

  const response = await fetch(provider.baseURL + "/chat/completions", {
    method: "POST",
    headers,
    signal: AbortSignal.timeout(Number(process.env.AI_PROVIDER_TIMEOUT_MS || 20000)),
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content: prompt }],
      max_tokens: maxOutputTokens || 1800,
      temperature: 0.2
    })
  });

  const raw = await response.text();
  let data;
  try { data = raw ? JSON.parse(raw) : {}; }
  catch { throw buildError(provider.name + " returned a non-JSON response.", response.status); }

  if (!response.ok) {
    const message = data?.error?.message || data?.message || provider.name + " request failed (HTTP " + response.status + ").";
    throw buildError(message, response.status, getRetryAfterSeconds(response, message));
  }

  const text = data?.choices?.[0]?.message?.content;
  if (typeof text !== "string" || !text.trim()) {
    throw buildError(provider.name + " returned an empty response.", 502);
  }
  return text.trim();
}

async function callAnthropic(provider, model, prompt, maxOutputTokens) {
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": provider.apiKey,
      "anthropic-version": "2023-06-01"
    },
    signal: AbortSignal.timeout(Number(process.env.AI_PROVIDER_TIMEOUT_MS || 20000)),
    body: JSON.stringify({
      model,
      max_tokens: maxOutputTokens || 1800,
      temperature: 0.2,
      messages: [{ role: "user", content: prompt }]
    })
  });

  const raw = await response.text();
  let data;
  try { data = raw ? JSON.parse(raw) : {}; }
  catch { throw buildError("Anthropic returned a non-JSON response.", response.status); }

  if (!response.ok) {
    const message = data?.error?.message || "Anthropic request failed (HTTP " + response.status + ").";
    throw buildError(message, response.status, getRetryAfterSeconds(response, message));
  }

  const text = (data?.content || []).filter((item) => item.type === "text").map((item) => item.text).join("\n");
  if (!text.trim()) throw buildError("Anthropic returned an empty response.", 502);
  return text.trim();
}

export async function generateWithFallback(context, prompt, options = {}) {
  const maxOutputTokens = options.maxOutputTokens || 1800;
  if (!context.providers.length) {
    throw new Error("No AI provider API keys are configured. Add at least one provider key in Vercel Environment Variables.");
  }

  let lastError = null;
  for (const provider of context.providers) {
    if (context.failedProviders.has(provider.name)) continue;

    for (const model of provider.models) {
      let rateLimitRetried = false;
      console.log("[AI] Trying provider=" + provider.name + ", model=" + model);
      try {
        const output = provider.name === "anthropic"
          ? await callAnthropic(provider, model, prompt, maxOutputTokens)
          : await callOpenAICompatible(provider, model, prompt, maxOutputTokens);
        console.log("[AI] Success provider=" + provider.name + ", model=" + model);
        return { text: output, provider: provider.name, model };
      } catch (error) {
        lastError = error;
        const status = Number(error.status);
        console.warn("[AI] Failed provider=" + provider.name + ", model=" + model + ", status=" + (status || "network") + ": " + error.message);

        // Honor short provider rate-limit windows once before abandoning a
        // model. This is especially useful for sequential transcript chunks.
        const retryAfterSeconds = Number(error.retryAfterSeconds);
        if (
          status === 429 &&
          !rateLimitRetried &&
          Number.isFinite(retryAfterSeconds) &&
          retryAfterSeconds > 0 &&
          retryAfterSeconds <= 30
        ) {
          rateLimitRetried = true;
          console.warn("[AI] Rate limited; retrying provider=" + provider.name + " after " + retryAfterSeconds + "s");
          await wait(Math.ceil(retryAfterSeconds * 1000) + 250);
          continue;
        }

        // These failures are usually provider/account-wide. Do not waste
        // time retrying sibling models with the same key; move to the next
        // configured provider immediately.
        const providerWideFailure =
          status === 401 || // invalid API key
          status === 403 || // permission / access denied
          status === 402 || // billing / payment required
          status === 429 || // rate limit or exhausted quota
          status === 408 || // provider timeout
          status >= 500 || // provider-side outage
          !status;          // network / connection failure

        if (providerWideFailure) {
          context.failedProviders.add(provider.name);
          break;
        }

        // Model-specific failures (for example, an unavailable model)
        // can still succeed with another model from the same provider.
      }
    }

    context.failedProviders.add(provider.name);
  }

  const finalError = new Error(lastError?.message || "All configured AI providers and models are unavailable.");
  finalError.status = lastError?.status || 503;
  throw finalError;
}
