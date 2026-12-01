import test from "node:test";
import assert from "node:assert/strict";
import { mergeTranscriptSources } from "../lib/source-merger.js";

test("merges multiple sources and removes exact duplicate paragraphs", () => {
  const result = mergeTranscriptSources([
    { source: "Captions", text: "Introduction to DBMS.\n\nA database stores organized data." },
    { source: "Audio", text: "A database stores organized data.\n\nSQL is used to query relational databases." }
  ]);
  assert.match(result, /Introduction to DBMS/);
  assert.match(result, /SQL is used/);
  assert.equal((result.match(/A database stores organized data/g) || []).length, 1);
});

test("ignores empty sources and normalizes duplicate text", () => {
  const result = mergeTranscriptSources([
    { source: "Transcript", text: "Normalization removes redundancy!" },
    { source: "OCR", text: "normalization removes redundancy" },
    { source: "Empty", text: "   " }
  ]);
  assert.equal((result.match(/Normalization removes redundancy/gi) || []).length, 1);
  assert.doesNotMatch(result, /## Empty/);
});