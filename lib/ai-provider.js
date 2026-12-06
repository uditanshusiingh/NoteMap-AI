// Multi-provider AI fallback for NoteMap AI.
// Providers are enabled only when their server-side API key exists.

const DEFAULT_ORDER = [
  "cloudflare", "gemini", "cohere", "nvidia", "groq", "openrouter"
  // OpenAI is intentionally excluded from automatic fallback because it may incur paid usage.
  // Add "openai" to AI_PROVIDER_ORDER only when OpenAI billing is configured.
];

const PROVIDERS = {
  groq: { key: "GROQ_API_KEY", baseURL: "https://api.groq.com/openai/v1", models: ["qwen/qwen3.8-27b", "openai/gpt-oss-20b", "openai/gpt-oss-120b"] },
  gemini: { key: "GEMINI_API_KEY", baseURL: "https://generativelanguage.googleapis.com/v1beta/openai", models: ["gemini-3.8-flash", "gemini-3.5-flash-lite"] },
  cerebras: { key: "CEREBRAS_API_KEY", baseURL: "https://api.cerebras.ai/v1", models: ["gpt-oss-120b", "llama3.1-8b"] },
  openrouter: { key: "OPENROUTER_API_KEY", baseURL: "https://openrouter.ai/api/v1", models: ["openrouter/free"] },
  cloudflare: { key: "CLOUDFLARE_API_TOKEN", models: ["@cf/meta/llama-3.1-8b-instruct"] },
  nvidia: { key: "NVIDIA_API_KEY", baseURL: "https://integrate.api.nvidia.com/v1", models: ["nvidia/nemotron-3-super-120b-a12b", "openai/gpt-oss-120b"] },
  cohere: { key: "COHERE_API_KEY", baseURL: "https://api.cohere.ai/compatibility/v1", models: ["command-a-03-2025", "command-r7b-12-2024"] },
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
    if (name === "cloudflare") {
      const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
      if (!accountId) return null;
      return {
        name,
        apiKey,
        baseURL: "https://api.cloudflare.com/client/v4/accounts/" + accountId + "/ai/run",
        models: readModels(name, provider)
      };
    }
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
    signal: AbortSignal.timeout(Number(process.env.AI_PROVIDER_TIMEOUT_MS || 7000)),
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

async function callCloudflare(provider, model, prompt, maxOutputTokens) {
  const response = await fetch(provider.baseURL + "/" + model, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + provider.apiKey
    },
    signal: AbortSignal.timeout(Number(process.env.AI_PROVIDER_TIMEOUT_MS || 7000)),
    body: JSON.stringify({
      messages: [{ role: "user", content: prompt }],
      max_tokens: maxOutputTokens || 1800,
      temperature: 0.2
    })
  });

  const raw = await response.text();
  let data;
  try { data = raw ? JSON.parse(raw) : {}; }
  catch { throw buildError("Cloudflare Workers AI returned a non-JSON response.", response.status); }

  if (!response.ok || data?.success === false) {
    const detail = data?.errors?.map((item) => item.message).filter(Boolean).join("; ");
    throw buildError(detail || data?.error?.message || "Cloudflare Workers AI request failed (HTTP " + response.status + ").", response.status);
  }

  const text = data?.result?.response || data?.result?.choices?.[0]?.message?.content || data?.choices?.[0]?.message?.content;
  if (typeof text !== "string" || !text.trim()) {
    throw buildError("Cloudflare Workers AI returned an empty response.", 502);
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
    signal: AbortSignal.timeout(Number(process.env.AI_PROVIDER_TIMEOUT_MS || 7000)),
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
      while (true) {
        console.log("[AI] Trying provider=" + provider.name + ", model=" + model);
        try {
          const output = provider.name === "anthropic"
            ? await callAnthropic(provider, model, prompt, maxOutputTokens)
            : provider.name === "cloudflare"
              ? await callCloudflare(provider, model, prompt, maxOutputTokens)
              : await callOpenAICompatible(provider, model, prompt, maxOutputTokens);
          console.log("[AI] Success provider=" + provider.name + ", model=" + model);
          return { text: output, provider: provider.name, model };
        } catch (error) {
          lastError = error;
          const status = Number(error.status);
          console.warn("[AI] Failed provider=" + provider.name + ", model=" + model + ", status=" + (status || "network") + ": " + error.message);

          const retryAfterSeconds = Number(error.retryAfterSeconds);
          if (
            status === 429 &&
            !rateLimitRetried &&
            Number.isFinite(retryAfterSeconds) &&
            retryAfterSeconds > 0 &&
            retryAfterSeconds <= 3
          ) {
            rateLimitRetried = true;
            console.warn("[AI] Brief rate limit; retrying provider=" + provider.name + " after " + retryAfterSeconds + "s");
            await wait(Math.ceil(retryAfterSeconds * 1000) + 250);
            continue;
          }
          if (status === 429 && retryAfterSeconds > 3) {
            console.warn("[AI] Skipping long rate-limit wait (" + retryAfterSeconds + "s) and moving to fallback model/provider.");
          }

          // A 429 can be model-specific (notably Groq TPM limits). Try the
          // remaining models for this provider before failing over entirely.
          const providerWideFailure =
            status === 401 ||
            status === 403 ||
            status === 402 ||
            status === 408 ||
            status >= 500 ||
            !status;

          if (providerWideFailure) {
            context.failedProviders.add(provider.name);
            break;
          }

          break;
        }
      }

      if (context.failedProviders.has(provider.name)) break;
    }

    context.failedProviders.add(provider.name);
  }

  const finalError = new Error(lastError?.message || "All configured AI providers and models are unavailable.");
  finalError.status = lastError?.status || 503;
  throw finalError;
}
