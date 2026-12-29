import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import sharp from "sharp";
import { smallPhoto, viewerPhoto } from "../src/lib/photos.ts";
import { showOriginal } from "../src/lib/viewer-fallback.ts";

const PUBLIC = new URL("../public/", import.meta.url);
const file = (src) => new URL(`.${src}`, PUBLIC).pathname;
const pictures = readdirSync(new URL("photos/", PUBLIC)).flatMap((album) =>
  readdirSync(new URL(`photos/${album}/`, PUBLIC)).filter((f) => f.endsWith(".jpg")).map((f) => `/photos/${album}/${f}`));

test("the viewer offers a lighter copy and the original, each at its real width", async () => {
  assert.match(readFileSync(new URL("../src/components/AlbumGallery.tsx", import.meta.url), "utf8"), /\{\.\.\.viewerPhoto\(album\.photos\[lightboxIdx\]\.src\)\}/);
  let all = 0, light = 0;
  for (const src of pictures) {
    const shown = viewerPhoto(src);
    const [copy, original] = shown.srcSet.split(", ").map((c) => c.split(" "));
    assert.equal(original[0], src);
    assert.equal(copy[0], shown.src);
    assert.ok(existsSync(file(copy[0])), `${src} has no viewer copy (node scripts/images.mjs)`);
    for (const [path, width] of [copy, original]) assert.equal(`${(await sharp(file(path)).metadata()).width}w`, width, path);
    const { exif, xmp, orientation } = await sharp(file(copy[0])).metadata();
    assert.deepEqual([exif, xmp, orientation], [undefined, undefined, undefined], `${copy[0]} carries details about the picture`);
    all += statSync(file(src)).size;
    light += statSync(file(copy[0])).size;
  }
  assert.ok(light < all * 0.5, `${light} of ${all} bytes`);
});

test("a picture without its copies says what to run", () => {
  for (const ask of [smallPhoto, viewerPhoto]) assert.throws(() => ask("/photos/nowhere/new.jpg"), /\/photos\/nowhere\/new\.jpg has no viewer copy, run node scripts\/images\.mjs/);
  assert.match(readFileSync(new URL("../src/pages/photos/[albumId].astro", import.meta.url), "utf8"), /has no viewer copy, run node scripts\/images\.mjs/);
});

test("a copy that fails to load gives way to the original, once", () => {
  const set = new Set(["srcset", "sizes"]);
  const loads = [];
  const img = { hasAttribute: (n) => set.has(n), removeAttribute: (n) => set.delete(n), set src(v) { loads.push(v); } };
  showOriginal(img, "/photos/a/one.jpg");
  showOriginal(img, "/photos/a/one.jpg"); // the original failed too
  assert.deepEqual(loads, ["/photos/a/one.jpg"]);
  assert.equal(set.size, 0);
  assert.match(readFileSync(new URL("../src/components/AlbumGallery.tsx", import.meta.url), "utf8"), /onError=\{\(e\) => showOriginal\(e\.currentTarget, album\.photos\[lightboxIdx\]\.src\)\}/);
});
