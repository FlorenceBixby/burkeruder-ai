import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanPhoto } from "./photo-clean.ts";

const SECRET = "GPS 30.2672N 97.7431W";
const bytes = (...parts: Array<number[] | string | Uint8Array>) => new Uint8Array(Buffer.concat(parts.map((p) => (typeof p === "string" ? Buffer.from(p, "latin1") : Buffer.from(p)))));
const has = (b: Uint8Array, s: string) => Buffer.from(b).includes(Buffer.from(s, "latin1"));

// An Exif block with an orientation and a place, in either byte order.
function exif(orientation: number, little = false): Uint8Array {
  const b = Buffer.alloc(8 + 2 + 24 + 4);
  const u16 = (v: number, at: number) => (little ? b.writeUInt16LE(v, at) : b.writeUInt16BE(v, at));
  const u32 = (v: number, at: number) => (little ? b.writeUInt32LE(v, at) : b.writeUInt32BE(v, at));
  b.write(little ? "II" : "MM", 0, "latin1");
  u16(42, 2); u32(8, 4); u16(2, 8);
  u16(0x0112, 10); u16(3, 12); u32(1, 14); u16(orientation, 18);
  u16(0x8825, 22); u16(4, 24); u32(1, 26); u32(38, 30);
  return bytes(b, SECRET);
}

// ── JPEG ──
const seg = (marker: number, body: Uint8Array) => bytes([0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255], body);
const SCAN = bytes(seg(0xda, bytes([1, 1, 0, 0, 63, 0])), [0x12, 0xff, 0x00, 0x34, 0xff, 0xd0, 0x56]);
const PICTURE = [seg(0xdb, bytes("tables")), seg(0xc2, bytes("frame")), SCAN, seg(0xc4, bytes("more tables")), SCAN];
const jpeg = (orientation = 6, little = false) => bytes(
  [0xff, 0xd8], seg(0xe0, bytes("JFIF\0rest")), seg(0xe1, bytes("Exif\0\0", exif(orientation, little))), seg(0xe1, bytes("http://ns.adobe.com/xap/1.0/\0", SECRET)),
  seg(0xe2, bytes("ICC_PROFILE\0colours")), seg(0xe2, bytes("MPF\0", SECRET)), seg(0xed, bytes("Photoshop 3.0\0", SECRET)), seg(0xee, bytes("Adobe\0x")), seg(0xfe, bytes(SECRET)),
  ...PICTURE, [0xff, 0xd9],
  // Phones add a second picture or a clip after the end.
  [0xff, 0xd8], seg(0xe1, bytes("Exif\0\0", exif(1))), [0xff, 0xd9], SECRET,
);

test("jpeg: the place, notes and anything after the picture go; the picture, colours and turn stay", () => {
  for (const little of [false, true]) {
    const out = cleanPhoto(jpeg(6, little), "jpg")!;
    assert.ok(!has(out, "GPS"));
    assert.ok(!has(out, "ns.adobe.com"));
    for (const keep of ["JFIF", "ICC_PROFILE", "Adobe\0x"]) assert.ok(has(out, keep), keep);
    assert.ok(Buffer.from(out).includes(Buffer.concat(PICTURE.map((p) => Buffer.from(p)))), "the picture data is untouched");
    assert.deepEqual([...out.slice(-2)], [0xff, 0xd9]);
    const at = Buffer.from(out).indexOf("Exif\0\0", 0, "latin1");
    // Big-endian, one entry: orientation, short, 1 value.
    assert.equal(Buffer.from(out).subarray(at + 6, at + 32).toString("hex"), "4d4d002a00000008" + "0001" + "0112000300000001" + "00060000" + "00000000");
    assert.deepEqual(cleanPhoto(out, "jpg"), out, "cleaning twice changes nothing");
  }
});

test("jpeg: an upright photo needs no Exif at all", () => {
  for (const o of [1, 0, 9]) assert.ok(!has(cleanPhoto(jpeg(o), "jpg")!, "Exif"), String(o));
});

test("jpeg: a photo cut off in the picture data is kept as far as it goes", () => {
  const cut = bytes([0xff, 0xd8], seg(0xe1, bytes("Exif\0\0", exif(1))), ...PICTURE);
  const out = cleanPhoto(cut, "jpg")!;
  assert.ok(!has(out, "GPS"));
  assert.deepEqual([...out], [0xff, 0xd8, ...PICTURE.flatMap((p) => [...p])]);
});

// ── PNG ──
const chunk = (type: string, body: Uint8Array | string = "") => {
  const b = bytes(body), len = Buffer.alloc(4);
  len.writeUInt32BE(b.length);
  return bytes(len, type, b, "crc!");
};
const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

test("png: text, dates and Exif go; the picture stays as it was", () => {
  const kept = [chunk("IHDR", "head"), chunk("iCCP", "colours"), chunk("pHYs", "size"), chunk("PLTE", "p"), chunk("tRNS", "t"), chunk("IDAT", "one"), chunk("IDAT", "two"), chunk("IEND")];
  const all = [kept[0], chunk("eXIf", exif(1)), chunk("tEXt", SECRET), kept[1], kept[2], chunk("tIME", "now"), chunk("iTXt", SECRET), chunk("zTXt", "x"), chunk("caNv", SECRET), ...kept.slice(3), bytes(SECRET)];
  assert.deepEqual(cleanPhoto(bytes(SIGNATURE, ...all), "png"), bytes(SIGNATURE, ...kept));
});

// ── WebP ──
const riff = (...chunks: Uint8Array[]) => { const body = bytes("WEBP", ...chunks), n = Buffer.alloc(4); n.writeUInt32LE(body.length); return bytes("RIFF", n, body); };
const part = (type: string, body: Uint8Array | string) => { const b = bytes(body), n = Buffer.alloc(4); n.writeUInt32LE(b.length); return bytes(type, n, b, b.length % 2 ? [0] : []); };

test("webp: Exif and XMP go, the header says so, and the turn stays", () => {
  const head = (flags: number) => part("VP8X", bytes([flags, 0, 0, 0, 1, 0, 0, 1, 0, 0]));
  const file = (o: number) => riff(head(0x3c), part("ICCP", "colours"), part("ALPH", "a"), part("VP8 ", "odd"), part("EXIF", exif(o, true)), part("XMP ", SECRET), part("ABCD", SECRET));
  const kept = [part("ICCP", "colours"), part("ALPH", "a"), part("VP8 ", "odd")];
  assert.deepEqual(cleanPhoto(bytes(file(1), SECRET), "webp"), riff(head(0x30), ...kept));
  const turned = cleanPhoto(file(8), "webp")!;
  assert.ok(!has(turned, "GPS"));
  assert.ok(has(turned, "EXIF"));
  assert.equal(turned[20], 0x38);
  assert.equal(Buffer.from(turned).readUInt32LE(4), turned.length - 8);
});

test("a file that isn't a whole picture is refused, not passed along", () => {
  for (const [name, b, kind] of [
    ["jpeg, header only", bytes([0xff, 0xd8, 0xff]), "jpg"],
    ["jpeg, a length past the end", bytes([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff], SECRET), "jpg"],
    ["jpeg, a length of zero", bytes([0xff, 0xd8, 0xff, 0xe1, 0, 0], ...PICTURE), "jpg"],
    ["jpeg, no picture", bytes([0xff, 0xd8], seg(0xe1, bytes("Exif\0\0")), [0xff, 0xd9]), "jpg"],
    ["png, no picture", bytes(SIGNATURE, chunk("IHDR", "h"), chunk("IEND")), "png"],
    ["png, cut off", bytes(SIGNATURE, chunk("IHDR", "h"), chunk("IDAT", "long data").slice(0, 12)), "png"],
    ["webp, no picture", riff(part("EXIF", exif(1))), "webp"],
    ["webp, a length past the end", bytes("RIFF", [9, 0, 0, 0], "WEBPVP8 ", [255, 255, 0, 0], "x"), "webp"],
  ] as const) assert.equal(cleanPhoto(b, kind), null, name);
});

test("a file in thousands of tiny pieces is refused; an ordinary number is fine", () => {
  const many = (n: number, piece: Uint8Array, other = piece) => Array.from({ length: n }, (_, i) => (i % 2 ? piece : other));
  const kept = { jpg: seg(0xdb, bytes()), png: chunk("IDAT"), webp: part("ALPH", "") };
  const dropped = { jpg: seg(0xfe, bytes()), png: chunk("tEXt"), webp: part("XMP ", "") };
  const file = {
    jpg: (p: Uint8Array[]) => bytes([0xff, 0xd8], ...p, SCAN, [0xff, 0xd9]),
    png: (p: Uint8Array[]) => bytes(SIGNATURE, chunk("IHDR", "h"), ...p, chunk("IDAT", "x"), chunk("IEND")),
    webp: (p: Uint8Array[]) => riff(...p, part("VP8 ", "x")),
  };
  for (const kind of ["jpg", "png", "webp"] as const) {
    assert.ok(cleanPhoto(file[kind](many(4000, kept[kind])), kind), kind);
    assert.equal(cleanPhoto(file[kind](many(6000, kept[kind])), kind), null, `${kind}, all kept`);
    assert.equal(cleanPhoto(file[kind](many(12000, kept[kind], dropped[kind])), kind), null, `${kind}, every other one kept`);
  }
});
