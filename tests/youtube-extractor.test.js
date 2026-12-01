import test from "node:test";
import assert from "node:assert/strict";
import { parseCaptionXml, parsePlayerResponse } from "../lib/youtube-extractor.js";

test("parseCaptionXml decodes entities and joins caption segments", () => {
  const xml = '<transcript><text start="0">Hello &amp; welcome</text><text start="2">to NoteMap AI</text></transcript>';
  assert.equal(parseCaptionXml(xml), "Hello & welcome to NoteMap AI");
});

test("parsePlayerResponse reads the embedded YouTube player JSON safely", () => {
  const player = {
    captions: {
      playerCaptionsTracklistRenderer: {
        captionTracks: [{ languageCode: "en", baseUrl: "https://example.test/captions" }]
      }
    },
    videoDetails: { title: 'A "quoted" title' }
  };
  const html = "<html><script>var ytInitialPlayerResponse = " + JSON.stringify(player) + ";</script></html>";
  assert.deepEqual(parsePlayerResponse(html), player);
});

test("parsePlayerResponse returns null when the page has no player data", () => {
  assert.equal(parsePlayerResponse("<html>no player response</html>"), null);
});
