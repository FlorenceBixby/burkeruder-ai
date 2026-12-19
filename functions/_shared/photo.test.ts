import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readCapped, sniffImage, ownPhotoKey, isFalMediaUrl, publicPhotoKey, servingContentType, isServableKey } from "./photo.ts";
import { toPublicCrew } from "./crew-public.ts";

const U = "123e4567-e89b-12d3-a456-426614174000";
const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
const jpg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
const webp = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50]);

test("sniffImage identifies real images by bytes and rejects everything else", () => {
  assert.equal(sniffImage(png), "png");
  assert.equal(sniffImage(jpg), "jpg");
  assert.equal(sniffImage(webp), "webp");
  assert.equal(sniffImage(new TextEncoder().encode("<svg onload=alert(1)></svg>")), null);
  assert.equal(sniffImage(new TextEncoder().encode("<html><script>alert(1)</script>")), null);
  assert.equal(sniffImage(new TextEncoder().encode("GIF89a")), null);
  assert.equal(sniffImage(new Uint8Array()), null);
});

test("ownPhotoKey accepts only references to our own photo path", () => {
  assert.equal(ownPhotoKey(`/api/photos/${U}.png`), `crew/${U}.png`);
  assert.equal(ownPhotoKey(`https://burkeruder.ai/api/photos/${U}.webp`), `crew/${U}.webp`);
  for (const bad of [
    `https://evil.test/api/photos/${U}.png`,
    `https://burkeruder.ai.evil.test/api/photos/${U}.png`,
    `//evil.test/api/photos/${U}.png`,
    `http://evil.test/x.png`,
    `/api/photos/../../etc/passwd`,
    `/api/photos/${U}.svg`,
    `/api/photos/${U}.png/extra`,
    `/api/photos/not-a-uuid.png`,
    `javascript:alert(1)`,
    "",
    null,
    42,
  ]) assert.equal(ownPhotoKey(bad as never), null, String(bad));
});

test("isFalMediaUrl: https fal media hosts only", () => {
  assert.equal(isFalMediaUrl("https://v3.fal.media/files/abc/x.png"), true);
  assert.equal(isFalMediaUrl("https://fal.media/files/x.png"), true);
  assert.equal(isFalMediaUrl("https://storage.googleapis.com/falserverless/x.png"), true);
  for (const bad of [
    "http://v3.fal.media/x.png",
    "https://fal.media.evil.test/x.png",
    "https://evilfal.media/x.png",
    "https://storage.googleapis.com/other-bucket/x.png",
    "https://user:pw@v3.fal.media/x.png",
    "https://v3.fal.media:8443/x.png",
    "https://169.254.169.254/latest/meta-data",
    "https://localhost/x.png",
    "not a url",
  ]) assert.equal(isFalMediaUrl(bad), false, bad);
});

test("publicPhotoKey drops anything that is not our key or a fal media URL", () => {
  assert.equal(publicPhotoKey(`crew/${U}.jpeg`), `crew/${U}.jpeg`); // existing-format key
  assert.equal(publicPhotoKey("https://v3.fal.media/files/a.png"), "https://v3.fal.media/files/a.png");
  assert.equal(publicPhotoKey("https://tracker.evil.test/pixel.gif"), null);
  assert.equal(publicPhotoKey("javascript:alert(1)"), null);
  assert.equal(publicPhotoKey(null), null);
});

test("the public crew mapper applies the photo rule", () => {
  const out = toPublicCrew({ id: "a", name: "n", photo_key: "https://tracker.evil.test/pixel.gif" });
  assert.equal(out.photo_key, null);
});

test("serving: unknown content types become octet-stream; only crew/<uuid>.<ext> keys are served", () => {
  assert.equal(servingContentType("image/svg+xml"), "application/octet-stream");
  assert.equal(servingContentType("text/html"), "application/octet-stream");
  assert.equal(servingContentType("image/png; charset=x"), "image/png");
  assert.equal(servingContentType(undefined), "application/octet-stream");
  assert.equal(isServableKey(`crew/${U}.png`), true);
  assert.equal(isServableKey("crew/../secret"), false);
  assert.equal(isServableKey("crew/nested/x.png"), false);
});

test("crew.ts never stores a client-supplied URL", () => {
  const src = readFileSync(new URL("../api/crew.ts", import.meta.url), "utf8");
  assert.ok(!/photo_key\s*=\s*uniform/.test(src), "photo_key must not be set from the raw uniform_url");
  assert.ok(src.includes("ownPhotoKey("));
  assert.ok(src.includes("PHOTOS.head("));
  assert.ok(src.includes("sniffImage("));
  assert.ok(!/file\.name\.split/.test(src), "extension must not come from the client file name");
});

function streamOf(...parts: number[][]) {
  return new ReadableStream<Uint8Array>({
    start(c) {
      for (const p of parts) c.enqueue(Uint8Array.from(p));
      c.close();
    },
  });
}

test("readCapped returns the bytes when under the cap and null once over it", async () => {
  assert.deepEqual(Array.from((await readCapped(streamOf([1, 2], [3]), 10))!), [1, 2, 3]);
  assert.equal(await readCapped(streamOf([1, 2, 3], [4, 5, 6]), 5), null);
  assert.deepEqual(Array.from((await readCapped(streamOf([1, 2, 3]), 3))!), [1, 2, 3]);
});

test("uniform.ts fetches fal output without following redirects", () => {
  const src = readFileSync(new URL("../api/uniform.ts", import.meta.url), "utf8");
  assert.ok(/fetch\(imageUrl,\s*\{\s*redirect:\s*"error"/.test(src));
  assert.ok(src.includes("readCapped("));
});
