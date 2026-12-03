const AUDIO_TYPES = {
  "audio/mpeg": { extensions: ["mp3"], check: b => (b.length > 3 && (b.subarray(0, 3).toString("ascii") === "ID3" || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0))) },
  "audio/wav": { extensions: ["wav"], check: b => b.length >= 12 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WAVE" },
  "audio/x-wav": { extensions: ["wav"], check: b => b.length >= 12 && b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WAVE" },
  "audio/mp4": { extensions: ["m4a"], check: b => b.length >= 12 && b.toString("ascii", 4, 8) === "ftyp" },
  "audio/aac": { extensions: ["aac"], check: b => b.length > 2 && b[0] === 0xff && (b[1] & 0xf6) === 0xf0 },
  "audio/flac": { extensions: ["flac"], check: b => b.length >= 4 && b.toString("ascii", 0, 4) === "fLaC" },
  "audio/webm": { extensions: ["webm"], check: b => b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3 },
  "audio/ogg": { extensions: ["ogg", "opus"], check: b => b.length >= 4 && b.toString("ascii", 0, 4) === "OggS" },
  "audio/opus": { extensions: ["opus", "ogg"], check: b => b.length >= 4 && b.toString("ascii", 0, 4) === "OggS" },
  "audio/x-ms-wma": { extensions: ["wma"], check: b => b.length >= 16 && b.subarray(0, 16).equals(Buffer.from([0x30,0x26,0xb2,0x75,0x8e,0x66,0xcf,0x11,0xa6,0xd9,0x00,0xaa,0x00,0x62,0xce,0x6c])) }
};

export function validateAudioUpload({ buffer, mimeType, fileName }) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) return { valid: false, status: 400, error: "Audio file is empty or invalid." };
  const mime = String(mimeType || "").toLowerCase().split(";")[0].trim();
  const extension = String(fileName || "").toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] || "";
  const type = AUDIO_TYPES[mime];
  if (!type || !type.extensions.includes(extension)) {
    return { valid: false, status: 415, error: "Audio MIME type and file extension must match a supported format (MP3, WAV, M4A, AAC, FLAC, WEBM, OGG or OPUS)." };
  }
  if (!type.check(buffer)) return { valid: false, status: 415, error: "The uploaded file content does not match its declared audio format." };
  return { valid: true, mimeType: mime };
}

function readJpegDimensions(buffer) {
  if (buffer.length < 6 || buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[buffer.length - 2] !== 0xff || buffer[buffer.length - 1] !== 0xd9) return null;
  let offset = 2;
  while (offset + 4 < buffer.length) {
    if (buffer[offset] !== 0xff) { offset += 1; continue; }
    const marker = buffer[offset + 1];
    offset += 2;
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > buffer.length) return null;
    const length = buffer.readUInt16BE(offset);
    if (length < 2 || offset + length > buffer.length) return null;
    if ([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)) {
      if (length < 7) return null;
      return { width: buffer.readUInt16BE(offset + 5), height: buffer.readUInt16BE(offset + 3) };
    }
    offset += length;
  }
  return null;
}

export function validateJpegDataUrl(dataUrl, { maxBytes = 650_000, maxPixels = 20_000_000 } = {}) {
  if (typeof dataUrl !== "string") return { valid: false, status: 400, error: "Image frame must be a JPEG data URL." };
  const match = dataUrl.match(/^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/i);
  if (!match) return { valid: false, status: 415, error: "Only valid JPEG image data is supported for video frames." };
  const encoded = match[1];
  const buffer = Buffer.from(encoded, "base64");
  if (!buffer.length || buffer.toString("base64").replace(/=+$/, "") !== encoded.replace(/=+$/, ""))
    return { valid: false, status: 400, error: "Image data is malformed." };
  if (buffer.length > maxBytes) return { valid: false, status: 413, error: "Each video frame must be a compressed image smaller than 650 KB." };
  const dimensions = readJpegDimensions(buffer);
  if (!dimensions || !dimensions.width || !dimensions.height)
    return { valid: false, status: 422, error: "JPEG image is corrupt or has no valid dimensions." };
  if (dimensions.width * dimensions.height > maxPixels)
    return { valid: false, status: 422, error: "Image dimensions exceed the allowed pixel limit." };
  return { valid: true, buffer, dimensions };
}
