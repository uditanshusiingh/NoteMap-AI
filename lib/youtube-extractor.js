const DEFAULT_LANGUAGES = ["en", "en-US", "hi", "en-GB"];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Transcript provider timed out.")), ms); })
  ]).finally(() => clearTimeout(timer));
}

function decodeEntities(value = "") {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([\da-f]+);/gi, (_, code) => String.fromCodePoint(parseInt(code, 16)));
}

function parsePlayerResponse(html) {
  const marker = "ytInitialPlayerResponse";
  const markerIndex = html.indexOf(marker);
  if (markerIndex < 0) return null;
  const start = html.indexOf("{", markerIndex);
  if (start < 0) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < html.length; index += 1) {
    const char = html[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        try { return JSON.parse(html.slice(start, index + 1)); }
        catch { return null; }
      }
    }
  }
  return null;
}

function parseCaptionXml(xml) {
  const segments = [...String(xml || "").matchAll(/<(?:text|p)\b[^>]*>([\s\S]*?)<\/(?:text|p)>/gi)]
    .map((match) => decodeEntities(match[1].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim())
    .filter(Boolean);
  return segments.join(" ").trim();
}

async function fetchWithRetry(url, options = {}, attempts = 3, fetchImpl = fetch) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetchImpl(url, {
        ...options,
        signal: AbortSignal.timeout(4500)
      });
      if (response.ok) return response;
      const error = new Error("YouTube returned HTTP " + response.status);
      error.status = response.status;
      lastError = error;
      if (response.status === 404 || response.status === 410 || response.status === 403) break;
    } catch (error) {
      lastError = error;
    }
    if (attempt < attempts - 1) await sleep(250 * (attempt + 1));
  }
  throw lastError || new Error("YouTube request failed.");
}

/**
 * Caption extraction fallback:
 * 1) Discover YouTube's available caption tracks from the watch page.
 * 2) Prefer the requested language, then common languages, then remaining tracks.
 * 3) Try original and auto-generated tracks without assuming either exists.
 */
export async function fetchYouTubeCaptions(videoId, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const requestedLanguage = options.language || "en";
  const watchUrl = "https://www.youtube.com/watch?v=" + encodeURIComponent(videoId);
  const page = await fetchWithRetry(watchUrl, {
    headers: { "User-Agent": "Mozilla/5.0 (compatible; NoteMapAI/1.0)" }
  }, 2, fetchImpl);
  const html = await page.text();
  const player = parsePlayerResponse(html);
  const tracks = player?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];

  if (!tracks.length) {
    throw new Error("This video does not expose accessible caption tracks.");
  }

  const preferred = [requestedLanguage, ...DEFAULT_LANGUAGES].filter(Boolean);
  const orderedTracks = [...tracks].sort((a, b) => {
    const aIndex = preferred.indexOf(a.languageCode);
    const bIndex = preferred.indexOf(b.languageCode);
    return (aIndex < 0 ? 999 : aIndex) - (bIndex < 0 ? 999 : bIndex);
  });

  const failures = [];
  for (const track of orderedTracks.slice(0, 4)) {
    if (!track.baseUrl) continue;
    try {
      const captionResponse = await fetchWithRetry(track.baseUrl, {}, 2, fetchImpl);
      const transcript = parseCaptionXml(await captionResponse.text());
      if (transcript.length >= 80) {
        return {
          transcript,
          language: track.languageCode || "unknown",
          source: track.kind === "asr" ? "youtube-auto-captions" : "youtube-original-captions",
          trackCount: tracks.length
        };
      }
    } catch (error) {
      failures.push(error.message);
    }
  }

  throw new Error(failures[0] || "YouTube caption tracks were found, but none returned usable text.");
}

export async function extractYouTubeTranscript(videoId, transcriptClient, options = {}) {
  const attempts = [
    async () => {
      const lines = await withTimeout(
        transcriptClient.fetchTranscript(videoId, { lang: options.language || "en" }),
        12000
      );
      const transcript = (lines || []).map((line) => line.text || "").join(" ").replace(/\s+/g, " ").trim();
      if (transcript.length < 80) throw new Error("Default caption track was empty or too short.");
      return { transcript, language: options.language || "en", source: "youtube-transcript-library" };
    },
    async () => fetchYouTubeCaptions(videoId, options)
  ];

  const failures = [];
  for (const attempt of attempts) {
    try {
      return await attempt();
    } catch (error) {
      failures.push(error.message || "Caption extraction failed.");
    }
  }

  const error = new Error("All available YouTube caption methods failed. " + failures.join(" | "));
  error.code = "CAPTIONS_UNAVAILABLE";
  throw error;
}

export { parseCaptionXml, parsePlayerResponse };
