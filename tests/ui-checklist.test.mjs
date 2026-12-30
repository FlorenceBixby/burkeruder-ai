import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const SRC = new URL("../src/", import.meta.url);
const read = (path) => readFileSync(new URL(path, SRC), "utf8");
const FILES = readdirSync(SRC, { recursive: true }).filter((f) => /\.(tsx|astro|css)$/.test(f));
const CSS = read("styles/globals.css");

test("whatever has the keyboard's focus shows it", () => {
  assert.match(CSS, /(^|\n):focus-visible \{\s*outline: \d+px solid var\(--accent\);/);
  assert.deepEqual(FILES.filter((f) => /outline\s*:\s*["']?(none|0)\b/.test(read(f))), []);
});
