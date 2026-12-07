
import { createAIContext, generateWithFallback } from "../ai-provider.js";
import { enforceRateLimit, enforceRequestBodySize, setApiSecurityHeaders } from "../rate-limit.js";
import { YoutubeTranscript } from "youtube-transcript";
import { extractYouTubeTranscript } from "../youtube-extractor.js";
import { mergeTranscriptSources } from "../source-merger.js";
import { enforcePlanQuota } from "../plan-limits.js";

// ------------------------------------------
// 1. YouTube Video ID
// ------------------------------------------

function getVideoId(input) {
  try {
    const url = new URL(String(input));
    const host = url.hostname.toLowerCase();
    if (url.protocol !== "https:" || url.username || url.password) return null;
    let id = null;
    if (host === "youtu.be") id = url.pathname.split("/").filter(Boolean)[0] || null;
    else if (["youtube.com", "www.youtube.com", "m.youtube.com"].includes(host)) {
      if (url.pathname === "/watch") id = url.searchParams.get("v");
      else {
        const parts = url.pathname.split("/").filter(Boolean);
        if (["shorts", "embed", "live"].includes(parts[0])) id = parts[1] || null;
      }
    }
    return typeof id === "string" && /^[A-Za-z0-9_-]{11}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

// ------------------------------------------
// 2. Utility Functions
// ------------------------------------------

const sleep = (ms) =>
  new Promise((resolve) => setTimeout(resolve, ms));

function splitTranscript(transcript, maxChars = 6500) {
  const words = transcript.split(/\s+/);
  const chunks = [];
  let currentChunk = "";

  for (const word of words) {
    if (
      currentChunk.length + word.length + 1 > maxChars &&
      currentChunk.length > 0
    ) {
      chunks.push(currentChunk);
      currentChunk = "";
    }

    currentChunk += (currentChunk ? " " : "") + word;
  }

  if (currentChunk) {
    chunks.push(currentChunk);
  }

  return chunks;
}

// ------------------------------------------
// 3. Language Instructions
// ------------------------------------------


function getLanguageInstruction(language) {
  const instructions = {
    hinglish: `
STRICT OUTPUT LANGUAGE: NATURAL ROMAN HINGLISH.

This instruction applies to EVERY part of the generated notes,
including headings, paragraphs, bullet points, tables, examples,
definitions, summaries and conclusions.

YOUR WRITING STYLE:
Write like an Indian college student naturally explaining
a technical topic to another student in a conversation.

Use Hindi sentence structure written in Roman letters,
combined naturally with English technical terms.

IMPORTANT: Do not write mostly English sentences with only
a few Hindi words added at the end.

CORRECT HINGLISH EXAMPLES:

- "AI ek aisi technology hai jo machines ko human intelligence
  jaise tasks perform karne mein help karti hai."

- "Market ke trends par lagataar nazar rakhna is agent ka main kaam hai."

- "Ye agent har transaction ke liye maximum investment limit
  decide karta hai, jaise ₹50,000."

- "Purchase order place karne se pehle ye user se confirmation leta hai."

- "Is process mein multiple AI Agents milkar ek common goal achieve karte hain."

INCORRECT ENGLISH-HEAVY EXAMPLES:

- "Continually market trends ko monitor karta hai."
- "Investment limit set karta hai."
- "Confirmation leke purchase order place karta hai aur notification bhejta hai."
- "This agent continuously monitors market trends."
- "The agent sets the investment limit for each transaction."

LANGUAGE RULES:

1. Hindi words must ALWAYS use Roman script.
   Write "hai", "karta hai", "samajhta hai", "iske through".
   Never use Devanagari characters.

2. Prefer natural Hindi sentence structure.
   For example:
   Instead of "Market trends ko monitor karta hai",
   write "Market ke trends par nazar rakhta hai."

3. Keep technical terms in English:
   AI Agent, Artificial Intelligence, Machine Learning,
   Deep Learning, LLM, API, Database, Framework,
   Workflow, Prompt Engineering, Investment Limit,
   Purchase Order, Notification, etc.

4. Do not unnecessarily translate technical terms.
   Explain their meaning naturally in Roman Hinglish.

5. TABLES MUST ALSO BE IN HINGLISH.
   Never assume table content can be written in English.

   Example:
   | Step | Agent Type | Kaam |
   |---|---|---|
   | 1 | Market Monitoring Agent | Market ke trends par lagataar nazar rakhta hai. |
   | 2 | Financial Advisor Agent | Har transaction ke liye maximum investment limit decide karta hai. |
   | 3 | Execution Agent | User se confirmation lene ke baad purchase order place karta hai aur notification bhejta hai. |

6. Do not write complete English paragraphs followed by Hindi translations.

7. Do not create separate English Explanation or Hindi Explanation sections.

8. Convert explanations into Roman Hinglish even when the
   original transcript is entirely in English.

9. Preserve code, formulas, acronyms, technical names,
   product names and standard programming syntax.

10. Keep the language natural. Do not translate every
    individual English word if it is a standard technical term.

FINAL QUALITY CHECK:
Before returning the notes, review EVERY explanatory sentence
and every table cell.

If a sentence sounds like an English sentence with a few
Hindi words inserted, rewrite it into natural Roman Hinglish.

No Devanagari script.
No English-only explanatory paragraphs.
No separate Hindi and English versions.
`,

    hindi: `
STRICT OUTPUT LANGUAGE: HINDI.

Write the entire explanation in natural, easy-to-understand
Hindi using Devanagari script.

Keep standard technical terms, programming keywords,
acronyms, API names, library names and product names
in English wherever appropriate.

Do not create separate English and Hindi versions.
Do not use unnecessary English sentences.
All headings, examples, explanations and tables must
follow the same Hindi language preference.
`,

    english: `
STRICT OUTPUT LANGUAGE: ENGLISH.

Write the entire response in clear, natural and
easy-to-understand English.

Keep technical terms, programming keywords, acronyms,
API names, library names and product names in their
standard English form.

Do not create separate Hindi and English versions.
Do not use Hindi or Devanagari.
All headings, examples, explanations and tables must
follow the same English language preference.
`
  };

  return instructions[language] || instructions.hinglish;
}


// ------------------------------------------
// Multi-provider routing is implemented in lib/ai-provider.js.

// 6. Markdown Cleanup
// ------------------------------------------

function cleanMarkdownOutput(content) {
  return String(content || "")
    .replace(/\\\|/g, "|")
    .replace(/\|\s*\|(?=\s*(?:---|[^|]))/g, "|\n|")
    .replace(/<br\s*\/?>/gi, ", ")
    .replace(
      /<\/?(?:div|p|table|thead|tbody|tr|th|td)\b[^>]*>/gi,
      ""
    )
    .replace(/[ \t]+$/gm, "")
    .trim();
}

// ------------------------------------------
// 7. Generate Notes from Transcript Chunks
// ------------------------------------------

async function generateChunkNotes(
  aiContext,
  chunks,
  style,
  language,
  subject,
  difficulty,
  outputStructure
) {
  const summaries = [];
  const providersUsed = new Set();

  const languageInstruction =
    getLanguageInstruction(language);

  const configuredConcurrency = Number(process.env.NOTES_CHUNK_CONCURRENCY || 2);
  const concurrency = Number.isFinite(configuredConcurrency)
    ? Math.min(4, Math.max(1, Math.floor(configuredConcurrency)))
    : 2;

  // Process a small batch concurrently, while keeping results in transcript order.
  // A conservative default protects free-tier provider quotas from sudden bursts.
  for (let start = 0; start < chunks.length; start += concurrency) {
    const batch = chunks.slice(start, start + concurrency);
    const batchResults = await Promise.all(batch.map(async (chunk, batchIndex) => {
      const i = start + batchIndex;
    console.log(
      `[PERFORMANCE] Processing transcript section ${i + 1}/${chunks.length}`
    );

    const prompt = `
You are an expert teacher and professional technical
study-notes writer.

Your task is to convert the provided transcript section
into accurate, well-organized and readable study notes.

SUBJECT / TOPIC FOCUS: ${subject || "No subject specified; infer the topic only from the transcript."}

Use the subject only to prioritize relevant terminology and organize the transcript.
The transcript remains the sole source of factual content. Do not add outside facts
or assume details that are not present in the transcript.

EXPLANATION LEVEL: ${difficulty}
- beginner: explain prerequisite ideas simply and define technical terms.
- intermediate: assume basic familiarity; explain important mechanisms and relationships.
- advanced: retain technical depth, precise terminology and nuanced details.

OUTPUT STRUCTURE: ${outputStructure}
- balanced: organized headings, definitions, explanations and examples where present.
- exam: emphasize examinable definitions, comparisons, key points and likely question themes.
- stepwise: explain processes in ordered steps and preserve sequence.
- quick: concise bullet points and essential takeaways; do not omit critical facts.

Apply these preferences without inventing facts or adding information absent from the transcript.

==================================================
MANDATORY OUTPUT LANGUAGE
==================================================

${languageInstruction}

These language rules have the highest priority for
all generated explanations.

Do not switch languages halfway through the response.
Do not generate translations or duplicate explanations.

==================================================
CONTENT RULES
==================================================

- Use ONLY information from the provided transcript section.
- Preserve all important concepts, definitions, facts and examples.
- Explain concepts clearly in the selected language.
- Do not invent facts, examples, technical terms or explanations.
- Do not guess unclear or incorrectly transcribed words.
- Preserve technical terminology, acronyms, names and product names.
- Avoid unnecessary repetition.
- Keep the original order of topics exactly as they appear.
- Do not move a later topic before an earlier topic.
- Do not combine unrelated topics.
- Do not write an overall introduction or conclusion for the entire video.
- This is one section of a larger document.

==================================================
STRICT MARKDOWN RULES
==================================================

1. OUTPUT FORMAT

- Return valid Markdown only.
- Never output HTML tags.
- Never use <br>, <br/>, <div>, <p>, <table> or other HTML tags.
- Never wrap Markdown in HTML.
- Do not escape Markdown characters unnecessarily.
- Do not put the entire response inside a code block.

2. HEADINGS

- Use ## for main topics.
- Use ### for subtopics.
- Use #### only when necessary.
- Do not use random heading levels.
- Keep headings in the transcript's original sequence.
- Write headings in the selected output language.

3. BULLET POINTS

- Use - for unordered lists.
- Use numbered lists only for ordered steps.
- Keep each bullet point on a separate line.
- Do not combine unrelated points into one bullet.

4. MARKDOWN TABLES

Use tables only when information genuinely needs
comparison or structured presentation.

Every table must follow this exact structure:

| Column 1 | Column 2 | Column 3 |
|---|---|---|
| Value 1 | Value 2 | Value 3 |
| Value 4 | Value 5 | Value 6 |

- Every row must be on a separate line.
- Every row must contain the same number of columns.
- Use exactly one pipe separator between adjacent columns.
- Never generate empty columns.
- Never generate malformed separators.
- Never put HTML tags inside table cells.
- If a cell contains multiple examples, separate them using commas.
- If information is too long for a table, use bullet points instead.
- Table headings and explanations must follow the selected language.

5. CHECKLISTS

- Use standard Markdown bullet points for ordinary lists.
- Do not use [ ] or [x] checkbox syntax.
- Keep each list item on a separate line.

6. CLEAN OUTPUT

- Do not output raw HTML.
- Do not output escaped HTML.
- Do not output unnecessary backslashes before pipe characters.
- Do not repeat table separators as normal text.
- Do not add decorative symbols unnecessarily.
- Ensure every heading and sentence is complete.
- Never end with an unfinished sentence or incomplete heading.

VISUAL LEARNING ASSETS
- When a concept genuinely benefits from an illustration (not a flowchart), you MUST include ONE image placeholder in this transcript section using exactly: ![Detailed self-contained educational image prompt](generate-image). Do not omit it for visually explainable topics such as anatomy, hardware, architecture, scientific concepts, UI concepts, or historical objects.
- Alt text must describe the subject, important components, essential labels, composition, and clean educational illustration style.
- Use Mermaid code fences for flowcharts and architecture/process diagrams. Never invent remote image URLs.

==================================================
NOTES STYLE
==================================================

${style}


==================================================
TRANSCRIPT SECTION ${i + 1} OF ${chunks.length}
==================================================

${chunk}

==================================================
FINAL LANGUAGE LOCK - HIGHEST PRIORITY
==================================================

The selected language is: ${language.toUpperCase()}. Follow the mandatory language rules above for every heading, sentence, bullet, table cell and example.

This language selection is mandatory for the complete output.

IMPORTANT:
- The NOTES STYLE must never override the selected language.
- Interview preparation instructions must never override the selected language.
- The transcript's original language must never override the selected language.
- Do not mix Hindi and English when the selected language is Hindi or English.
- When Hinglish is selected, use natural Roman Hinglish only.
- When Hindi is selected, use Hindi in Devanagari script.
- When English is selected, use English only.

Return the notes strictly in the selected language.
`;


    const maxOutputTokens = Math.min(1200, Math.max(700, Number(process.env.NOTES_MAX_OUTPUT_TOKENS || 850)));
    const generated = await generateWithFallback(aiContext, prompt, {
      maxOutputTokens
    });
    providersUsed.add(generated.provider + " / " + generated.model);

    const sectionNotes =
      cleanMarkdownOutput(generated.text);

    if (!sectionNotes) {
      throw new Error(
        `AI generated empty notes for section ${i + 1}.`
      );
    }

    console.log(
      `[PERFORMANCE] Section ${i + 1}/${chunks.length} completed`
    );
      return sectionNotes;
    }));

    summaries.push(...batchResults);
  }

  return { summaries, providersUsed: [...providersUsed] };
}

// ------------------------------------------
// 8. Combine Section Notes
// ------------------------------------------

function combineSectionNotes(summaries) {
  console.log(
    "[PERFORMANCE] Combining notes in original transcript order"
  );

  const validSections = summaries
    .map((note) => note?.trim())
    .filter(Boolean);

  if (validSections.length === 0) {
    throw new Error(
      "No valid study notes were generated."
    );
  }

  return validSections.join("\n\n---\n\n");
}

// ------------------------------------------
// 9. Main API Handler
// ------------------------------------------

export default async function handler(req, res) {
  setApiSecurityHeaders(res);
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({
      error: "Method not allowed."
    });
  }

  if (!enforceRequestBodySize(req, res, 110_000)) return;
  if (!(await enforceRateLimit(req, res, { scope: "notes-generate", limit: 8 }))) return;
  try {
    if (!(await enforcePlanQuota(req, res, "notes", { consume: false }))) return;
    const {
      url = "",
      transcript: suppliedTranscript = "",
      subject: suppliedSubject = "",
      difficulty: suppliedDifficulty = "intermediate",
      outputStructure: suppliedStructure = "balanced",
      mode = "detailed",
      language = "hinglish"
    } = req.body || {};

    // Guest accounts may use only the public YouTube URL-to-notes flow.
    // They cannot submit arbitrary transcripts, uploaded-source text or media-derived text.
    if (req.isGuest) {
      const sourceList = Array.isArray(req.body?.transcriptSources) ? req.body.transcriptSources : [];
      if (typeof url !== "string" || !getVideoId(url) ||
          String(suppliedTranscript || "").trim() || sourceList.length) {
        return res.status(403).json({
          error: "Guest access is limited to generating notes from a valid HTTPS YouTube video URL. Log in to use uploaded or pasted sources.",
          code: "GUEST_ACCESS_RESTRICTED"
        });
      }
    }

    // ------------------------------------------
    // 10. Validate Language and Mode
    // ------------------------------------------

    const allowedLanguages = [
      "hindi",
      "english",
      "hinglish"
    ];

    const allowedModes = [
      "detailed",
      "revision",
      "interview"
    ];

    const selectedLanguage =
      allowedLanguages.includes(language)
        ? language
        : "hinglish";

    const selectedMode =
      allowedModes.includes(mode)
        ? mode
        : "detailed";

    console.log(
      "[PERFORMANCE] Selected notes language:",
      selectedLanguage
    );

    console.log(
      "[PERFORMANCE] Selected notes style:",
      selectedMode
    );

    // ------------------------------------------
    // ------------------------------------------
    // 11. Multi-provider AI Configuration
    // ------------------------------------------

    const aiContext = createAIContext();

    if (!aiContext.providers.length) {
      return res.status(500).json({
        error: "No AI provider API keys are configured. Add at least one provider key in Vercel Environment Variables."
      });
    }

    console.log(
      "[AI] Available providers:",
      aiContext.providers.map((provider) => provider.name).join(", ")
    );

    const sourceList = Array.isArray(req.body?.transcriptSources)
      ? req.body.transcriptSources.slice(0, 8)
      : [];
    let transcript = mergeTranscriptSources([
      { source: "Provided transcript", text: String(suppliedTranscript || "").trim() },
      ...sourceList.map((source, index) => ({
        source: String(source?.source || "Additional source " + (index + 1)).slice(0, 80),
        text: String(source?.text || "").slice(0, 90000)
      }))
    ]);

    // ------------------------------------------
    // 12. YouTube Transcript Extraction
    // ------------------------------------------

    if (!transcript && url) {
      const videoId = getVideoId(url);

      if (!videoId) {
        return res.status(400).json({
          error:
            "This YouTube URL could not be recognized."
        });
      }

      try {
        const transcriptStart = Date.now();
        console.log("[PERFORMANCE] YouTube multi-pass caption extraction started");

        const extracted = await extractYouTubeTranscript(videoId, YoutubeTranscript, {
          language: req.body?.captionLanguage || "en"
        });
        transcript = extracted.transcript;

        console.log("[PERFORMANCE] Caption extraction source:", extracted.source);
        console.log("[PERFORMANCE] Caption language:", extracted.language);
        console.log(
          `[PERFORMANCE] YouTube caption extraction completed in ${
            ((Date.now() - transcriptStart) / 1000).toFixed(2)
          } seconds`
        );

      } catch (error) {
        console.error("All YouTube caption extraction methods failed:", error);

        return res.status(422).json({
          code: "CAPTIONS_UNAVAILABLE",
          fallbackAvailable: true,
          error: "We couldn't retrieve captions from this video. Captions are not the only extraction method: upload the video's audio for speech-to-text, upload the video for visual/frame analysis, or paste a transcript manually. The uploaded sources will be combined before note generation."
        });
      }
    }

    // ------------------------------------------
    // 13. Transcript Validation
    // ------------------------------------------

    if (transcript.length < 80) {
      return res.status(400).json({
        error:
          "Transcript is too short. Please provide at least 80 characters."
      });
    }

    if (transcript.length > 90000) {
      return res.status(413).json({
        error:
          "Transcript is too long for one request. Split the video into smaller sections."
      });
    }

    // Consume the daily notes quota only after a usable transcript is ready.
    // Caption failures followed by cloud transcription are one generation, not two.
    if (!(await enforcePlanQuota(req, res, "notes"))) return;

    // ------------------------------------------
    // 14. Notes Styles
    // ------------------------------------------

    const styles = {
      detailed: `
Create comprehensive educational notes.

Include:
- Clear explanations of concepts.
- Important definitions.
- Relevant examples.
- Important facts and technical details.
- Relationships between concepts.
- Step-by-step explanations wherever needed.

Explain difficult concepts in simple language.
Do not unnecessarily shorten important explanations.
`,

      revision: `
Create concise last-minute revision notes.

Prioritize:
- Definitions.
- Formulas.
- Important facts.
- Key concepts.
- Differences and comparisons.
- Important technical points.

Avoid unnecessary elaboration while preserving
the information required for effective revision.
`,

      interview: `
Create interview-oriented study notes.

Include:
- Core concepts.
- Practical examples.
- Common interview questions.
- Clear answers.
- Follow-up questions.
- Common mistakes.
- Important technical distinctions.

Keep explanations useful for fresher and internship
interviews without inventing information.
`
    };

    const selectedStyle =
      styles[selectedMode];

    // ------------------------------------------
    // 15. Split Transcript
    // ------------------------------------------

    const configuredChunkChars = Number(process.env.NOTES_CHUNK_CHARS || 5000);
    const chunkChars = Number.isFinite(configuredChunkChars)
      ? Math.min(6000, Math.max(2500, Math.floor(configuredChunkChars)))
      : 4200;
    const allChunks = splitTranscript(transcript, chunkChars);
    // Guest sessions receive only the first generated section; full note content
    // is generated and returned only for authenticated accounts.
    const chunks = req.isGuest ? allChunks.slice(0, 1) : allChunks;

    console.log(
      "[PERFORMANCE] Multi-provider AI generation started"
    );

    console.log(
      "[AI] Provider order:",
      aiContext.providers.map((provider) => provider.name).join(" -> ")
    );

    console.log(
      "[PERFORMANCE] Selected language:",
      selectedLanguage
    );

    console.log(
      "[PERFORMANCE] Transcript characters:",
      transcript.length
    );

    console.log(
      "[PERFORMANCE] Transcript sections:",
      chunks.length
    );

    const generationStart = Date.now();

    // ------------------------------------------
    // 16. Generate and Combine Notes
    // ------------------------------------------

    const generationResult = await generateChunkNotes(
      aiContext,
      chunks,
      selectedStyle,
      selectedLanguage,
      String(suppliedSubject || "").trim().slice(0, 100),
      ["beginner", "intermediate", "advanced"].includes(suppliedDifficulty) ? suppliedDifficulty : "intermediate",
      ["balanced", "exam", "stepwise", "quick"].includes(suppliedStructure) ? suppliedStructure : "balanced"
    );

    const sectionNotes = generationResult.summaries;

    const notes = combineSectionNotes(
      sectionNotes
    );

    console.log(
      `[PERFORMANCE] Total multi-provider generation completed in ${
        ((Date.now() - generationStart) / 1000).toFixed(2)
      } seconds`
    );

    console.log(
      "[PERFORMANCE] Final notes characters:",
      notes.length
    );

    // ------------------------------------------
    // 17. API Response
    // ------------------------------------------

    return res.status(200).json({
      notes,
      previewOnly: Boolean(req.isGuest),
      mode: selectedMode,
      language: selectedLanguage,
      providersUsed: generationResult.providersUsed,
      transcriptCharacters: transcript.length,
      transcriptSections: chunks.length
    });

  } catch (error) {
    console.error(
      "Note generation failed:",
      error
    );

    if (error.status === 429 || error.status === 503) {
      return res.status(503).json({
        error: "All configured AI providers are currently rate-limited or unavailable. Please add another provider key or try again later."
      });
    }

    if (error.status === 401 || error.status === 403) {
      return res.status(502).json({
        error: "Configured AI providers rejected their API credentials. Check the provider keys in Vercel Environment Variables."
      });
    }

    if (error.status === 413) {
      return res.status(413).json({
        error:
          "The request exceeded an AI provider's token limit. Try a shorter transcript."
      });
    }

    return res.status(500).json({ error: "Note generation failed. Please try again." });
  }
}
