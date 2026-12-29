import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const SRC = new URL("../src/", import.meta.url);
const read = (path) => readFileSync(new URL(path, SRC), "utf8");
// What visitors see: the captain's console is left as it is.
const PUBLIC = readdirSync(SRC, { recursive: true }).filter((f) => /\.(tsx|astro|css)$/.test(f) && f !== "views/Admin.tsx");
const CSS = read("styles/globals.css");

test("no text a visitor sees is smaller than 11 px", () => {
  const small = PUBLIC.flatMap((f) => [...read(f).matchAll(/font-?[sS]ize: *"?(0\.\d+)rem/g)].filter((m) => Number(m[1]) < 0.6875).map((m) => `${f} ${m[1]}`));
  assert.deepEqual(small, []);
});

const block = (selector) => CSS.slice(CSS.indexOf(`${selector} {`), CSS.indexOf("}", CSS.indexOf(`${selector} {`)));
const vars = (selector) => Object.fromEntries([...block(selector).matchAll(/--([\w-]+): *([^;]+);/g)].map((m) => [m[1], m[2]]));
const light = vars(":root");
const value = (theme, name) => {
  const v = theme[name] ?? light[name];
  return v?.startsWith("var(") ? value(theme, v.slice(6, -1)) : v;
};
const luminance = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
  .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
  .reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

test("the green and red used for words can be read in both themes", () => {
  for (const [name, theme] of [["light", light], ["dark", vars('[data-theme="dark"]')]]) {
    for (const ink of ["seafoam-text", "accent-text", "muted"]) {
      for (const paper of ["bg", "card-bg"]) {
        const ratio = contrast(value(theme, ink), value(theme, paper));
        assert.ok(ratio >= 4.5, `${name}: ${ink} on ${paper} is ${ratio.toFixed(1)} to 1`);
      }
    }
  }
});

test("words on themed backgrounds use those two", () => {
  // The page-change curtain is always dark, so it keeps the light green.
  const pale = PUBLIC.filter((f) => f !== "components/CurtainReveal.tsx")
    // Lines with a `label:` name a dot's colour, not a word's.
    .flatMap((f) => [...read(f).replace(/.*label: ".*/g, "").matchAll(/(?<![-\w])color: *"?(var\(--(seafoam|accent|red-zissou)\)|#C0392B)/g)].map((m) => `${f} ${m[1]}`));
  assert.deepEqual(pale, []);
});
