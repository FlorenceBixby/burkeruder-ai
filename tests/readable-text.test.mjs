import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const SRC = new URL("../src/", import.meta.url);
const read = (path) => readFileSync(new URL(path, SRC), "utf8");
// What visitors see: the captain's console is left as it is.
const PUBLIC = readdirSync(SRC, { recursive: true }).filter((f) => /\.(tsx|astro|css)$/.test(f) && f !== "views/Admin.tsx");
const CSS = read("styles/globals.css");

// A calc() that only adds and takes away lengths is one size: its result.
const LENGTH = String.raw`\d*\.?\d+(?:px|rem|em)`;
const summed = (value) => value.replace(new RegExp(String.raw`calc\(\s*(${LENGTH}(?:\s+[+-]\s+${LENGTH})+)\s*\)`, "g"), (_, sum) => {
  const px = sum.split(/\s+(?=[+-]\s)|(?<=\s[+-])\s+/).reduce((all, part) => {
    if (part === "+" || part === "-") return { ...all, sign: part === "+" ? 1 : -1 };
    return { total: all.total + all.sign * parseFloat(part) * (part.endsWith("px") ? 1 : 16), sign: 1 };
  }, { total: 0, sign: 1 }).total;
  return `${px}px`;
});
// Every size a style can be given: "9px", fontSize: 9, .6rem, clamp(0.5rem, …) by its smallest, and both sides of a condition.
const VALUE = String.raw`\s*[:=]\s*\{?((?:"[^"]*"|'[^']*'|\([^)]*\)|[^,;}\n])*)`;
const sizesIn = (text) => [...text.matchAll(new RegExp(String.raw`(?:font-?[sS]ize|\bfont(?=\s*:))` + VALUE, "g"))].flatMap(([, value]) => {
  const smallest = summed(value).replace(/\b(?:clamp|max|min)\(([^,]*)[^)]*\)/g, "$1");
  const bare = /^\s*\d*\.?\d+\s*$/.test(smallest);
  return [...smallest.matchAll(bare ? /(\d*\.?\d+)/g : /(\d*\.?\d+)(px|rem|em)\b/g)].map(([, n, unit]) => Number(n) * (unit && unit !== "px" ? 16 : 1));
});

test("no text a visitor sees is smaller than 11 px", () => {
  for (const sample of ['font-size: 9px;', "fontSize: 9,", 'fontSize: ".6rem"', 'font-size: clamp(0.5rem, 2vw, 1rem);', 'fontSize: wide ? "1rem" : "10px"', "fontSize={9}", "font: italic 9px serif;"]) {
    assert.ok(sizesIn(sample).some((px) => px < 11), `not seen: ${sample}`);
  }
  assert.deepEqual(sizesIn('fontSize: "calc(1rem + 2px)",'), [18]);
  assert.deepEqual(sizesIn("font-size: calc(12px - 4px);"), [8]);
  assert.ok(sizesIn('fontSize: "calc(0.5rem + 1vw)",').includes(8));
  assert.deepEqual(PUBLIC.flatMap((f) => sizesIn(read(f)).filter((px) => px < 11).map((px) => `${f} ${px}px`)), []);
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

// Surfaces that stay dark in both themes, where the paler colours are the readable ones.
const DARK = {
  "components/AlbumGallery.tsx": "#131D25", // the photo viewer and the captions on pictures
  "components/CurtainReveal.tsx": "#1B3A4B",
  "components/JaguarShark.tsx": "#060D14",
  "components/ZissouEasterEgg.tsx": "#181D2B",
  "views/Crew.tsx": "#254655", // the initial where a photo would be
  "views/Photos.tsx": "#131D25",
};
const PALE_ON_DARK = { "components/CurtainReveal.tsx": "var(--seafoam)", "components/BookCards.tsx": "var(--seafoam-light)" };
const hex = (r, g, b) => `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;
const over = ([r, g, b, a], paper) => hex(...[r, g, b].map((v, i) => v * a + parseInt(paper.slice(1 + 2 * i, 3 + 2 * i), 16) * (1 - a)));

const coloursIn = (text) => [...text.matchAll(new RegExp(String.raw`(?<![-\w])color` + VALUE, "g"))].map((m) => m[1]);
const PALE = /var\(--(?:seafoam|seafoam-light|accent|red-zissou|sand|sand-dark)\)|#C0392B|#7FB5B0|rgba?\(/i;

// The one light green that sits on a dark box in an otherwise themed page: the crew icons' hover.
const HOVER_ON_DARK = { "views/Crew.tsx": '(e.currentTarget as HTMLElement).style.color = "var(--seafoam)";' };
// White words on a red fill, where they can be read, are not a pale colour.
const BLOCKS = (file) => (file.endsWith(".css") ? /\{[^{}]*\}/g : /style=\{\{.*?\}\}/gs);
const RED_FILL = /(?<![-\w])background(?:-color|Color)?\s*:\s*["']?(?:#C0392B|var\(--(?:red-zissou|accent)\))["']?\s*(?=[,;}])/i;
const WHITE = /(?<![-\w])color\s*:\s*["']?rgba\(\s*255\s*,\s*255\s*,\s*255\s*,\s*([\d.]+)\s*\)["']?/g;
const withoutWhiteOnRed = (block) => (RED_FILL.test(block)
  ? block.replace(WHITE, (all, alpha) => (contrast(over([255, 255, 255, Number(alpha)], "#C0392B"), "#C0392B") >= 4.5 ? "" : all))
  : block);

function hardToRead(file, source) {
  const text = source.replace(HOVER_ON_DARK[file] ?? "", "").replace(BLOCKS(file), withoutWhiteOnRed);
  // Not words: a dot's colour (`label:`), the shark's lights (`cx:`) and the diamonds between headings.
  const words = text.replace(/.*(?:label: "|cx: |>◆<).*/g, "");
  return coloursIn(words).filter((value) => {
    if (!PALE.test(value)) return false;
    if (value.includes(PALE_ON_DARK[file])) return false;
    const rgba = [...value.matchAll(/rgba?\(([^)]*)\)/g)].map((m) => [...m[1].split(",").map(Number), 1].slice(0, 4));
    const rest = value.replace(/rgba?\([^)]*\)/g, "");
    return !(DARK[file] && rgba.length && !PALE.test(rest) && rgba.every((c) => contrast(over(c, DARK[file]), DARK[file]) >= 4.5));
  });
}

test("words are not written in a pale colour, in a condition or with rgba", () => {
  for (const sample of ['color: here ? "var(--accent)" : "var(--fg)",', 'color: "rgba(127,181,176,0.5)",', "color: #C0392B;", 'style.color = "var(--seafoam)";']) {
    assert.equal(hardToRead("views/Home.tsx", sample).length, 1, `not seen: ${sample}`);
  }
  assert.equal(hardToRead("components/JaguarShark.tsx", 'color: "rgba(127,181,176,0.35)",').length, 1);
  // White on a red button can be read; fainter white, or white on anything else, is still caught.
  const button = (paper, alpha) => `<button style={{ background: ${paper}, color: "rgba(255,255,255,${alpha})" }}>`;
  assert.deepEqual(hardToRead("views/Home.tsx", button('"#C0392B"', 0.95)), []);
  assert.deepEqual(hardToRead("a.css", ".a { background: var(--red-zissou); color: rgba(255, 255, 255, 0.95); }"), []);
  for (const faint of [button('"#C0392B"', 0.5), button('"var(--card-bg)"', 0.95), button('on ? "#C0392B" : "none"', 0.95)]) assert.equal(hardToRead("views/Home.tsx", faint).length, 1, faint);
  // The crew icons' hover is on a box that is dark in both themes: that one line, and no other.
  const hover = '(e.currentTarget as HTMLElement).style.color = "var(--seafoam)";';
  assert.ok(read("views/Crew.tsx").includes(hover), "the light green, as the box is dark");
  assert.deepEqual(hardToRead("views/Crew.tsx", hover), []);
  assert.equal(hardToRead("views/Crew.tsx", `${hover}\n${hover}`).length, 1);
  assert.equal(hardToRead("views/Crew.tsx", 'color: "var(--seafoam)",').length, 1);
  assert.equal(hardToRead("views/Home.tsx", hover).length, 1);
  assert.deepEqual(PUBLIC.flatMap((f) => hardToRead(f, read(f)).map((value) => `${f} ${value.trim()}`)), []);
});

// A style that sets words and also fades them: fading undoes the colour's contrast.
const faded = (file, text) => [...text.matchAll(file.endsWith(".css") ? /\{[^{}]*\}/g : /style=\{\{.*?\}\}/gs)]
  .map((m) => m[0]).filter((style) => /(?<![-\w])color\s*:|font-?[sS]ize/.test(style) && /(?<![-\w])opacity\s*:\s*["']?0?\.\d/.test(style));

test("words are not faded", () => {
  assert.equal(faded("a.tsx", '<span style={{ color: "var(--fg)",\n opacity: 0.7 }}>').length, 1);
  assert.equal(faded("a.css", ".a { font-size: 1rem; opacity: .5; }").length, 1);
  // The drifting sea creatures are pictures.
  assert.deepEqual(PUBLIC.filter((f) => f !== "components/FloatingElements.tsx").flatMap((f) => faded(f, read(f)).map((s) => `${f} ${s.slice(0, 90)}`)), []);
});

test("large red words are a truer red, and still readable", () => {
  const dark = vars('[data-theme="dark"]');
  for (const theme of [light, dark]) {
    for (const paper of ["bg", "card-bg"]) assert.ok(contrast(value(theme, "accent-text-large"), value(theme, paper)) >= 3);
  }
  // From 24 px (1.5rem) up.
  const styles = PUBLIC.flatMap((f) => [...read(f).matchAll(/style=\{\{.*?\}\}/gs)].map((m) => [f, m[0]]));
  const large = styles.filter(([, style]) => sizesIn(style).some((px) => px >= 24) && /var\(--accent-text/.test(style));
  assert.ok(large.length >= 5);
  assert.deepEqual(large.filter(([, style]) => !style.includes("var(--accent-text-large)")).map(([f, s]) => `${f} ${s.slice(0, 90)}`), []);
});

test("the current page's name in the menu is in the readable red, and the line under it stays red", () => {
  const menu = read("components/Navbar.tsx");
  assert.equal(menu.match(/color: [^,]*\? "var\(--accent-text\)"/g)?.length, 2);
  assert.match(menu, /borderBottom: [^,]*\? "2px solid var\(--accent\)"/);
});

test("the focus ring shows against the page and the cards in both themes", () => {
  const ink = CSS.match(/\n:focus-visible \{\s*outline: \d+px solid var\(--([\w-]+)\);/)?.[1];
  assert.ok(ink);
  for (const [name, theme] of [["light", light], ["dark", vars('[data-theme="dark"]')]]) {
    for (const paper of ["bg", "card-bg"]) {
      const ratio = contrast(value(theme, ink), value(theme, paper));
      assert.ok(ratio >= 3, `${name}: ${ink} on ${paper} is ${ratio.toFixed(1)} to 1`);
    }
  }
});
