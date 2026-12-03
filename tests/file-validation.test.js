import test from "node:test";
import assert from "node:assert/strict";
import { validateAudioUpload, validateJpegDataUrl } from "../lib/file-validation.js";

test("accepts MP3 bytes only when MIME and extension agree", () => {
  const buffer = Buffer.from("ID3\x04\x00\x00\x00\x00\x00\x00audio-data", "binary");
  assert.equal(validateAudioUpload({ buffer, mimeType: "audio/mpeg", fileName: "lecture.mp3" }).valid, true);
  assert.equal(validateAudioUpload({ buffer, mimeType: "audio/wav", fileName: "lecture.mp3" }).valid, false);
  assert.equal(validateAudioUpload({ buffer, mimeType: "audio/mpeg", fileName: "lecture.wav" }).valid, false);
});

test("rejects audio files with a spoofed extension and invalid signature", () => {
  const buffer = Buffer.from("this is not audio");
  const result = validateAudioUpload({ buffer, mimeType: "audio/mpeg", fileName: "lecture.mp3" });
  assert.equal(result.valid, false);
  assert.equal(result.status, 415);
});

function makeJpeg(width = 16, height = 16) {
  const frame = Buffer.from([
    0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x00, 0x03, 0x11, 0x00,
    0xff, 0xd9
  ]);
  return "data:image/jpeg;base64," + frame.toString("base64");
}

test("accepts a JPEG data URL with valid dimensions", () => {
  const result = validateJpegDataUrl(makeJpeg());
  assert.equal(result.valid, true);
  assert.deepEqual(result.dimensions, { width: 16, height: 16 });
});

test("rejects non-JPEG and malformed image data URLs", () => {
  assert.equal(validateJpegDataUrl("data:image/png;base64,aGVsbG8=").status, 415);
  assert.equal(validateJpegDataUrl("data:image/jpeg;base64,not-base64!").valid, false);
});

test("rejects truncated JPEG data without an end marker", () => {
  const full = Buffer.from(makeJpeg().split(",")[1], "base64");
  const truncated = "data:image/jpeg;base64," + full.subarray(0, -2).toString("base64");
  const result = validateJpegDataUrl(truncated);
  assert.equal(result.valid, false);
  assert.equal(result.status, 422);
});

test("rejects JPEG dimensions above the pixel limit", () => {
  const result = validateJpegDataUrl(makeJpeg(6000, 4000), { maxPixels: 20_000_000 });
  assert.equal(result.valid, false);
  assert.equal(result.status, 422);
});
