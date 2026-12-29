// Makes the smaller pictures the pages show, from the originals in public/.
// Run it after adding photos: node scripts/images.mjs
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import sharp from "sharp";

const PUBLIC = new URL("../public/", import.meta.url).pathname;
const small = (from, to, width, quality) =>
  sharp(PUBLIC + from).rotate().resize({ width, withoutEnlargement: true }).webp({ quality, effort: 6 }).toFile(PUBLIC + to);

for (const width of [480, 840]) await small("avatar.png", `avatar-${width}.webp`, width, 80);

// Thumbnail sizes, so the page can leave the right space before a picture arrives.
const sizes = {};
for (const album of readdirSync(`${PUBLIC}photos`)) {
  mkdirSync(`${PUBLIC}photos/${album}/small`, { recursive: true });
  mkdirSync(`${PUBLIC}photos/${album}/large`, { recursive: true });
  for (const file of readdirSync(`${PUBLIC}photos/${album}`).filter((f) => f.endsWith(".jpg")).sort()) {
    const { width, height } = await small(`photos/${album}/${file}`, `photos/${album}/small/${file.replace(".jpg", ".webp")}`, 800, 70);
    // What the viewer shows on most screens: no side longer than 1800, and finer than the small one.
    const large = await sharp(`${PUBLIC}photos/${album}/${file}`).rotate()
      .resize({ width: 1800, height: 1800, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 90, smartSubsample: true, effort: 6 })
      .toFile(`${PUBLIC}photos/${album}/large/${file.replace(".jpg", ".webp")}`);
    // The original, as it is shown (turned upright), for screens that need more.
    const original = (await sharp(`${PUBLIC}photos/${album}/${file}`).metadata()).autoOrient;
    sizes[`/photos/${album}/${file}`] = [width, height, large.width, original.width, original.height];
  }
}
writeFileSync(new URL("../src/lib/photo-sizes.json", import.meta.url), JSON.stringify(sizes, null, 1) + "\n");
