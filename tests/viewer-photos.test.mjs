import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";

const PHOTOS = new URL("../public/photos/", import.meta.url);

test("the photo viewer shows a lighter copy of each picture", () => {
  assert.match(readFileSync(new URL("../src/components/AlbumGallery.tsx", import.meta.url), "utf8"), /src=\{largePhoto\(album\.photos\[lightboxIdx\]\.src\)\}/);
  let all = 0, light = 0;
  for (const album of readdirSync(PHOTOS)) {
    for (const file of readdirSync(new URL(`${album}/`, PHOTOS)).filter((f) => f.endsWith(".jpg"))) {
      const copy = new URL(`${album}/large/${file.replace(".jpg", ".webp")}`, PHOTOS);
      assert.ok(existsSync(copy), `${album}/${file} has no viewer copy (node scripts/images.mjs)`);
      all += statSync(new URL(`${album}/${file}`, PHOTOS)).size;
      light += statSync(copy).size;
    }
  }
  assert.ok(light < all * 0.4, `${light} of ${all} bytes`);
});
