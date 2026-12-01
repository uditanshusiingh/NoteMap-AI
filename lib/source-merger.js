/** Merge extracted sources and remove repeated paragraphs while retaining provenance. */
export function mergeTranscriptSources(sources = []) {
  const seen = new Set();
  const merged = [];
  for (const entry of sources) {
    const source = String(entry?.source || "Extracted content").trim();
    const text = String(entry?.text || "").replace(/\r\n?/g, "\n").trim();
    if (!text) continue;
    const uniqueBlocks = [];
    for (const rawBlock of text.split(/\n\s*\n/)) {
      const block = rawBlock.trim();
      if (!block) continue;
      const key = block.toLowerCase().replace(/[^\\p{L}\\p{N}]+/gu, " ").replace(/\s+/g, " ").trim();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      uniqueBlocks.push(block);
    }
    if (uniqueBlocks.length) merged.push("## " + source + "\n\n" + uniqueBlocks.join("\n\n"));
  }
  return merged.join("\n\n").trim();
}