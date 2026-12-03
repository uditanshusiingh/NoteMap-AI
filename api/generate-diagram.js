import { createAIContext, generateWithFallback } from "../lib/ai-provider.js";
import { enforceRateLimit, enforceRequestBodySize, setApiSecurityHeaders } from "../lib/rate-limit.js";
import { enforcePlanQuota } from "../lib/plan-limits.js";

const DIAGRAM_TYPES = {
  flowchart: "Use Mermaid flowchart TD or LR. Show decisions with diamond nodes and clearly labeled branches.",
  sequence: "Use Mermaid sequenceDiagram. Declare participants and show messages in chronological order.",
  mindmap: "Use Mermaid mindmap syntax with one root and a clear hierarchy of branches.",
  class: "Use Mermaid classDiagram. Show classes, key attributes/methods and relationships only when relevant.",
  er: "Use Mermaid erDiagram. Show entities, key attributes and cardinality relationships.",
  state: "Use Mermaid stateDiagram-v2. Show states, transitions and meaningful event labels.",
  timeline: "Use Mermaid timeline. Arrange the important events or stages chronologically."
};

const LANGUAGE_RULES = {
  hinglish: "Use concise Roman Hinglish labels. Keep standard technical terms in English. Never use Devanagari.",
  hindi: "Use concise Hindi labels in Devanagari, retaining standard technical terms in English.",
  english: "Use concise academic English labels."
};

function extractMermaid(source) {
  let code = String(source || "").trim();
  const fenced = code.match(/```(?:mermaid)?\s*([\s\S]*?)\s*```/i);
  if (fenced) code = fenced[1].trim();
  code = code.replace(/^\s*mermaid\s*\n/i, "").trim();
  return code;
}


export function validateMindmap(source) {
  const code = extractMermaid(source).replace(/\r\n?/g, "\n");
  const lines = code.split("\n").map((raw) => ({ raw, text: raw.trim() })).filter(({ text }) => text && !text.startsWith("%%"));
  if (!/^mindmap\s*$/i.test(lines[0]?.text || "")) return { valid: false, error: "Missing mindmap declaration." };
  const nodes = lines.slice(1);
  if (!nodes.length) return { valid: false, error: "Mindmap needs exactly one root node." };
  let roots = 0, previous = 0;
  for (let i = 0; i < nodes.length; i += 1) {
    const raw = nodes[i].raw, indent = raw.length - raw.trimStart().length;
    if (raw.includes("\t") || indent % 2) return { valid: false, error: "Use spaces in two-space indentation increments (line " + (i + 2) + ")." };
    if (i === 0 && indent !== 2) return { valid: false, error: "Root must be indented by exactly two spaces after mindmap." };
    if (indent === 2) roots += 1;
    if (indent < 2 || (i > 0 && indent > previous + 2)) return { valid: false, error: "Invalid hierarchy or skipped parent level at line " + (i + 2) + "." };
    previous = indent;
  }
  if (roots !== 1) return { valid: false, error: "Exactly one root node is allowed." };
  return { valid: true, error: "" };
}

export default async function handler(req, res) {
  setApiSecurityHeaders(res);
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed." });
  }
  if (!enforceRequestBodySize(req, res, 20_000)) return;
  if (!(await enforceRateLimit(req, res, { scope: "diagram-studio", limit: 10, fallbackOnStoreError: true }))) return;
  if (!(await enforcePlanQuota(req, res, "diagrams"))) return;

  const topic = String(req.body?.topic || "").trim();
  const diagramType = String(req.body?.diagramType || "flowchart");
  const detail = String(req.body?.detail || "balanced");
  const language = String(req.body?.language || "hinglish");
  const repair = req.body?.repair === true;
  const previousDiagram = String(req.body?.diagram || "").slice(0, 12000);
  const repairReason = String(req.body?.repairReason || "").slice(0, 1000);

  if (topic.length < 8) return res.status(400).json({ error: "Please describe the concept in at least 8 characters." });
  if (topic.length > 2_500) return res.status(413).json({ error: "Description is too long. Maximum 2,500 characters." });
  if (!DIAGRAM_TYPES[diagramType]) return res.status(400).json({ error: "Choose a supported diagram type." });

  const detailRule = detail === "simple"
    ? "Keep it simple: 5-8 nodes or elements, suitable for quick revision."
    : detail === "detailed"
    ? "Make it detailed but readable: include the important components, relationships and steps; avoid overcrowding."
    : "Use a balanced level of detail: include the core components and relationships without overcrowding.";
  const languageRule = LANGUAGE_RULES[language] || LANGUAGE_RULES.hinglish;

  try {
    const aiContext = createAIContext();
    if (!aiContext.providers.length) {
      return res.status(503).json({ error: "No AI provider is configured. Add at least one supported free-tier provider API key in Vercel Environment Variables." });
    }

    const prompt = [
      "You are an expert educator and technical diagram designer.",
      repair ? "Repair the supplied Mermaid diagram and preserve its meaning." : "Create exactly one accurate, useful Mermaid diagram for the user's topic.",
      "DIAGRAM TYPE: " + diagramType + ". " + DIAGRAM_TYPES[diagramType],
      "DETAIL: " + detailRule,
      "LABEL LANGUAGE: " + languageRule,
      "TOPIC: " + topic,
      ...(repair ? ["ORIGINAL SOURCE:\n" + previousDiagram, "RENDER/VALIDATION ERROR:\n" + repairReason] : []),
      "OUTPUT CONTRACT: Return ONLY valid Mermaid source code. Do not use Markdown fences, explanations, titles, or commentary.",
      ...(diagramType === "mindmap" ? ["MINDMAP RULES: exactly one root node indented by two spaces after mindmap. Every child level adds exactly two spaces. Never skip a parent level or create a second root."] : []),
      "Use a valid Mermaid diagram declaration matching the selected type. Keep node IDs simple and unique. Never use Mermaid reserved words such as end, subgraph, graph, flowchart, class, state, or direction keywords as node IDs; use alternatives such as finishNode. Put each statement on its own line. Quote labels containing punctuation or special characters. Use only Mermaid syntax supported by Mermaid 11.",
      "Do not use HTML, script tags, external links, Markdown images, or placeholder nodes. Do not invent facts. If the topic is a process, preserve the correct order and decision branches.",
      "Before returning, verify that the diagram declaration and syntax match the selected diagram type and that every referenced node or participant is defined."
    ].join("\n\n");

    let generated = await generateWithFallback(aiContext, prompt, { maxOutputTokens: 2200 });
    let diagram = extractMermaid(generated.text);
    if (!diagram || diagram.length > 12_000) {
      return res.status(502).json({ error: "The AI provider did not return a usable diagram. Please try a shorter or clearer description." });
    }
    if (diagramType === "mindmap") {
      let check = validateMindmap(diagram);
      for (let attempt = 0; !check.valid && attempt < 2; attempt += 1) {
        generated = await generateWithFallback(aiContext, prompt + "\n\nFix this validation error: " + check.error + "\nOriginal source:\n" + diagram + "\nReturn only corrected Mermaid mindmap source. Exactly one root; two-space indentation per level.", { maxOutputTokens: 2200 });
        diagram = extractMermaid(generated.text);
        check = validateMindmap(diagram);
      }
      if (!check.valid) return res.status(502).json({ error: "Mindmap hierarchy could not be repaired automatically. Please try again.", validationError: check.error });
    }

    const firstLine = diagram.split("\n").find((line) => line.trim()) || "";
    const validStarts = /^(flowchart|graph|sequenceDiagram|classDiagram|erDiagram|stateDiagram-v2|stateDiagram|mindmap|timeline)\b/i;
    if (!validStarts.test(firstLine.trim())) {
      return res.status(502).json({ error: "The AI response was not valid Mermaid source. Please generate it again." });
    }

    return res.status(200).json({
      diagram,
      validation: diagramType === "mindmap" ? validateMindmap(diagram) : undefined,
      provider: generated.provider,
      model: generated.model
    });
  } catch (error) {
    console.error("[DIAGRAM STUDIO] Generation failed:", error);
    const status = Number(error.status);
    const message = status === 429 || status === 503
      ? "AI providers are temporarily rate-limited. Please try again shortly."
      : status === 401 || status === 403
      ? "AI provider credentials were rejected. Check the server configuration."
      : "Could not generate the diagram. Please try again.";
    return res.status(status === 429 || status === 503 ? 503 : 502).json({ error: message });
  }
}

export const config = { maxDuration: 45 };
