
import OpenAI from "openai";
import { YoutubeTranscript } from "youtube-transcript";

// ------------------------------------------
// 1. YouTube Video ID
// ------------------------------------------

function getVideoId(input) {
  try {
    const url = new URL(input);

    if (url.hostname === "youtu.be") {
      return url.pathname.slice(1);
    }

    if (
      url.hostname === "youtube.com" ||
      url.hostname.endsWith(".youtube.com")
    ) {
      if (url.pathname === "/watch") {
        return url.searchParams.get("v");
      }

      const parts = url.pathname.split("/").filter(Boolean);

      if (["shorts", "embed", "live"].includes(parts[0])) {
        return parts[1];
      }
    }
  } catch {
    return null;
  }

  return null;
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
// 4. Groq Client and Rate-Limit Pacing
// ------------------------------------------

let lastGroqRequestAt = 0;

async function waitForGroq(minIntervalMs = 32000) {
  const elapsed = Date.now() - lastGroqRequestAt;
  const remaining = minIntervalMs - elapsed;

  if (remaining > 0) {
    console.log(
      `[PERFORMANCE] Waiting ${(remaining / 1000).toFixed(1)} seconds for Groq rate limits`
    );

    await sleep(remaining);
  }

  lastGroqRequestAt = Date.now();
}

// ------------------------------------------
// 5. Groq Request with Retry
// ------------------------------------------


async function callGroq(
  client,
  model,
  prompt,
  {
    maxOutputTokens = 1800,
    reasoningEffort = "low",
    minIntervalMs = 32000
  } = {}
) {
  const maxAttempts = 3;

  // Primary model ke baad fallback models
  const fallbackModels = [
    model,
    "openai/gpt-oss-20b",
    "qwen/qwen3.8-27b"
  ];

  // Duplicate models remove karo
  const modelsToTry = [...new Set(fallbackModels)];

  let lastError = null;

  for (const currentModel of modelsToTry) {
    console.log(
      `[PERFORMANCE] Trying Groq model: ${currentModel}`
    );

    let modelRateLimited = false;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      await waitForGroq(minIntervalMs);

      try {
        const response = await client.responses.create({
          model: currentModel,
          reasoning: {
            effort: reasoningEffort
          },
          max_output_tokens: maxOutputTokens,
          input: prompt
        });

        console.log(
          "[PERFORMANCE] Groq response status:",
          response.status
        );

        if (response.status === "incomplete") {
          const reason = response.incomplete_details?.reason;

          console.error(
            "[PERFORMANCE] Incomplete Groq response:",
            {
              model: currentModel,
              reason,
              maxOutputTokens,
              usage: response.usage
            }
          );

          if (
            reason === "max_output_tokens" &&
            attempt < maxAttempts
          ) {
            maxOutputTokens = Math.min(
              maxOutputTokens * 2,
              12000
            );

            continue;
          }

          throw new Error(
            `Groq output incomplete. Reason: ${reason || "Unknown"}`
          );
        }

        if (response.status !== "completed") {
          throw new Error(
            `Groq generation did not complete. Status: ${response.status}`
          );
        }

        const output = response.output_text;

        if (!output || !output.trim()) {
          throw new Error("Groq returned an empty response.");
        }

        console.log(
          `[PERFORMANCE] Successful model: ${currentModel}`
        );

        console.log(
          "[PERFORMANCE] Groq output tokens:",
          response.usage?.output_tokens
        );

        return output;

      } catch (error) {
        lastError = error;

        const status = Number(error.status);

        // Rate limit: immediately next model try karo
        if (status === 429) {
          modelRateLimited = true;

          console.warn(
            `[PERFORMANCE] ${currentModel} rate limit reached. Switching model...`
          );

          break;
        }

        const temporaryError =
          [408, 409, 500, 502, 503, 504].includes(status) ||
          error.name === "APIConnectionTimeoutError" ||
          error.name === "APIConnectionError";

        if (!temporaryError || attempt === maxAttempts) {
          throw error;
        }

        const delay = 35000 * attempt;

        console.log(
          `[PERFORMANCE] Temporary error on ${currentModel}. Retry ${attempt}/${maxAttempts} after ${delay / 1000}s`
        );

        await sleep(delay);
      }
    }

    if (modelRateLimited) {
      continue;
    }
  }

  console.error(
    "[PERFORMANCE] All configured Groq models failed."
  );

  throw lastError || new Error(
    "All Groq models are currently unavailable. Please try again later."
  );
}


// ------------------------------------------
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
  client,
  model,
  chunks,
  style,
  language
) {
  const summaries = [];

  const languageInstruction =
    getLanguageInstruction(language);

  for (let i = 0; i < chunks.length; i++) {
    console.log(
      `[PERFORMANCE] Processing transcript section ${i + 1}/${chunks.length}`
    );

    const prompt = `
You are an expert teacher and professional technical
study-notes writer.

Your task is to convert the provided transcript section
into accurate, well-organized and readable study notes.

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

==================================================
NOTES STYLE
==================================================

${style}


==================================================
TRANSCRIPT SECTION ${i + 1} OF ${chunks.length}
==================================================

${chunks[i]}

==================================================
FINAL LANGUAGE LOCK - HIGHEST PRIORITY
==================================================

${languageInstruction}

The selected language is: ${language.toUpperCase()}.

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


    const rawSectionNotes = await callGroq(
      client,
      model,
      prompt,
      {
        maxOutputTokens: 1800,
        reasoningEffort: "low"
      }
    );

    const sectionNotes =
      cleanMarkdownOutput(rawSectionNotes);

    if (!sectionNotes) {
      throw new Error(
        `AI generated empty notes for section ${i + 1}.`
      );
    }

    summaries.push(sectionNotes);

    console.log(
      `[PERFORMANCE] Section ${i + 1}/${chunks.length} completed`
    );
  }

  return summaries;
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
  if (req.method !== "POST") {
    return res.status(405).json({
      error: "Method not allowed."
    });
  }

  try {
    const {
      url = "",
      transcript: suppliedTranscript = "",
      mode = "detailed",
      language = "hinglish"
    } = req.body || {};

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
    // 11. Groq Configuration
    // ------------------------------------------

    const apiKey = process.env.GROQ_API_KEY;

    const model =
      process.env.GROQ_MODEL ||
      "openai/gpt-oss-120b";

    if (!apiKey) {
      return res.status(500).json({
        error:
          "GROQ_API_KEY is missing. Add it to your environment variables."
      });
    }

    const client = new OpenAI({
      apiKey,
      baseURL: "https://api.groq.com/openai/v1",
      timeout: 120000,
      maxRetries: 0
    });

    let transcript = String(
      suppliedTranscript
    ).trim();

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

        console.log(
          "[PERFORMANCE] YouTube transcript extraction started"
        );

        const lines =
          await YoutubeTranscript.fetchTranscript(videoId);

        transcript = lines
          .map((line) => line.text)
          .join(" ");

        console.log(
          `[PERFORMANCE] YouTube transcript extraction completed in ${
            ((Date.now() - transcriptStart) / 1000).toFixed(2)
          } seconds`
        );

      } catch (error) {
        console.error(
          "Transcript extraction failed:",
          error
        );

        return res.status(422).json({
          error:
            "We couldn't access captions for this video. Try another video or paste its transcript manually."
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

    const chunks = splitTranscript(
      transcript,
      6500
    );

    console.log(
      "[PERFORMANCE] Groq generation started"
    );

    console.log(
      "[PERFORMANCE] Model:",
      model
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

    const sectionNotes = await generateChunkNotes(
      client,
      model,
      chunks,
      selectedStyle,
      selectedLanguage
    );

    const notes = combineSectionNotes(
      sectionNotes
    );

    console.log(
      `[PERFORMANCE] Total Groq generation completed in ${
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
      mode: selectedMode,
      language: selectedLanguage,
      model,
      transcriptCharacters: transcript.length,
      transcriptSections: chunks.length
    });

  } catch (error) {
    console.error(
      "Note generation failed:",
      error
    );

    if (error.status === 429) {
      return res.status(429).json({
        error:
          "Groq free-tier rate limit reached. Please wait before generating notes again."
      });
    }

    if (
      error.status === 401 ||
      error.status === 403
    ) {
      return res.status(error.status).json({
        error:
          "Groq authentication failed. Check your GROQ_API_KEY."
      });
    }

    if (error.status === 413) {
      return res.status(413).json({
        error:
          "The request exceeded Groq's token limit. Try a shorter transcript."
      });
    }

    return res.status(500).json({
      error:
        error.message ||
        "Note generation failed. Please try again."
    });
  }
}
