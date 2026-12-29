// Takes everything out of an uploaded photo that isn't the picture: where and when it was
// taken, the camera, notes, thumbnails, and anything added after the end of the file.
// It keeps only the parts it knows, and never touches the picture data, so nothing is lost in
// quality. Which way up the photo goes is kept, or phone photos would turn on their side.

import type { ImageKind } from "./photo.ts";

const ascii = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));
const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const text = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));

// A real photo has at most a few hundred pieces. Each one costs memory, so there is a ceiling.
const MAX_PIECES = 5000;

function join(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/** The orientation in an Exif block, 1 to 8. 1 (upright) when there is none or it can't be read. */
function orientationIn(exif: Uint8Array): number {
  try {
    const v = view(exif), little = ascii(exif, 0, 2) === "II";
    if (v.getUint16(2, little) !== 42) return 1;
    const dir = v.getUint32(4, little);
    for (let i = 0; i < v.getUint16(dir, little); i++) {
      const at = dir + 2 + i * 12;
      if (v.getUint16(at, little) !== 0x0112) continue;
      const value = v.getUint16(at + 8, little);
      return value >= 1 && value <= 8 ? value : 1;
    }
  } catch { /* a broken block tells us nothing */ }
  return 1;
}

/** An Exif block that holds an orientation and nothing else. */
const exifWith = (orientation: number) =>
  Uint8Array.of(0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0);

const EXIF = "Exif\0\0";

function cleanJpeg(b: Uint8Array): Uint8Array<ArrayBuffer> | null {
  const parts: Uint8Array[] = [];
  let at = 2, orientation = 1, pictured = false;
  for (let pieces = 0; ;) {
    if (at + 1 >= b.length) { if (!pictured) return null; break; } // cut off: keep what there is
    if (b[at] !== 0xff) return null;
    if (b[at + 1] === 0xff) { at++; continue; } // padding
    if (++pieces > MAX_PIECES) return null;
    const marker = b[at + 1];
    if (marker === 0xd9) { parts.push(b.subarray(at, at + 2)); break; }
    if (at + 4 > b.length) return null;
    const length = (b[at + 2] << 8) | b[at + 3];
    let end = at + 2 + length;
    if (length < 2 || end > b.length) return null;
    if (marker === 0xda) {
      // The picture data runs to the next real marker.
      while (end < b.length && !(b[end] === 0xff && b[end + 1] !== 0 && !(b[end + 1] >= 0xd0 && b[end + 1] <= 0xd7))) end++;
      pictured = true;
    }
    const isNote = (marker >= 0xe0 && marker <= 0xef) || marker === 0xfe;
    const starts = (s: string) => ascii(b, at + 4, s.length) === s;
    if (marker === 0xe1 && starts(EXIF)) orientation = orientationIn(b.subarray(at + 4 + EXIF.length, end));
    // Of the notes, only these change how the picture is drawn.
    const drawn = (marker === 0xe0 && starts("JFIF\0")) || (marker === 0xe2 && starts("ICC_PROFILE\0")) || (marker === 0xee && starts("Adobe"));
    if (!isNote || drawn) parts.push(b.subarray(at, end));
    at = end;
  }
  if (!pictured) return null;
  const exif = orientation === 1 ? [] : [Uint8Array.of(0xff, 0xe1, 0, 2 + EXIF.length + 26), text(EXIF), exifWith(orientation)];
  // After JFIF, which has to come first.
  const first = parts[0][1] === 0xe0 ? 1 : 0;
  return join([b.subarray(0, 2), ...parts.slice(0, first), ...exif, ...parts.slice(first)]);
}

const PNG_KEEP = new Set(["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "gAMA", "cHRM", "sRGB", "iCCP", "cICP", "sBIT", "bKGD", "pHYs", "acTL", "fcTL", "fdAT"]);

function cleanPng(b: Uint8Array): Uint8Array<ArrayBuffer> | null {
  const parts = [b.subarray(0, 8)];
  let pictured = false;
  for (let at = 8, pieces = 0; ;) {
    if (at + 12 > b.length || ++pieces > MAX_PIECES) return null;
    const type = ascii(b, at + 4, 4), end = at + 12 + view(b).getUint32(at);
    if (end > b.length) return null;
    if (PNG_KEEP.has(type)) parts.push(b.subarray(at, end));
    if (type === "IDAT") pictured = true;
    if (type === "IEND") return pictured ? join(parts) : null;
    at = end;
  }
}

const WEBP_KEEP = new Set(["VP8X", "VP8 ", "VP8L", "ALPH", "ANIM", "ANMF", "ICCP"]);

function cleanWebp(b: Uint8Array): Uint8Array<ArrayBuffer> | null {
  const parts: Uint8Array[] = [];
  const last = Math.min(b.length, 8 + view(b).getUint32(4, true));
  let pictured = false, orientation = 1, header: Uint8Array | undefined;
  for (let at = 12, pieces = 0; at < last;) {
    if (at + 8 > last || ++pieces > MAX_PIECES) return null;
    const type = ascii(b, at, 4), size = view(b).getUint32(at + 4, true), end = at + 8 + size + (size % 2);
    if (end > last) return null;
    if (type === "EXIF") {
      const block = b.subarray(at + 8, at + 8 + size);
      orientation = orientationIn(ascii(block, 0, 6) === EXIF ? block.subarray(6) : block);
    }
    if (WEBP_KEEP.has(type)) parts.push(type === "VP8X" ? (header = b.slice(at, end)) : b.subarray(at, end));
    if (type === "VP8 " || type === "VP8L" || type === "ANMF") pictured = true;
    at = end;
  }
  if (!pictured) return null;
  if (header) {
    if (header.length < 18) return null;
    header[8] &= ~0x0c; // no Exif, no XMP
    if (orientation !== 1) {
      header[8] |= 0x08;
      parts.push(text("EXIF"), Uint8Array.of(26, 0, 0, 0), exifWith(orientation));
    }
  }
  const body = join([text("WEBP"), ...parts]);
  const size = new Uint8Array(4);
  view(size).setUint32(0, body.length, true);
  return join([text("RIFF"), size, body]);
}

/** The photo with only its picture left, or null when the file can't be followed to its end. */
export function cleanPhoto(bytes: Uint8Array, kind: ImageKind): Uint8Array<ArrayBuffer> | null {
  try {
    return kind === "jpg" ? cleanJpeg(bytes) : kind === "png" ? cleanPng(bytes) : cleanWebp(bytes);
  } catch {
    return null;
  }
}
