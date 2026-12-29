// Makes the small pictures the pages show, from the originals in public/.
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
  for (const file of readdirSync(`${PUBLIC}photos/${album}`).filter((f) => f.endsWith(".jpg")).sort()) {
    const { width, height } = await small(`photos/${album}/${file}`, `photos/${album}/small/${file.replace(".jpg", ".webp")}`, 800, 70);
    sizes[`/photos/${album}/${file}`] = [width, height];
  }
}
writeFileSync(new URL("../src/lib/photo-sizes.json", import.meta.url), JSON.stringify(sizes, null, 1) + "\n");
