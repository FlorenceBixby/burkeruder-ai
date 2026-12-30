import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const SRC = new URL("../src/", import.meta.url);
const read = (path) => readFileSync(new URL(path, SRC), "utf8");
const FILES = readdirSync(SRC, { recursive: true }).filter((f) => /\.(tsx|astro|css)$/.test(f));
const CSS = read("styles/globals.css");

test("whatever has the keyboard's focus shows it", () => {
  assert.match(CSS, /(^|\n):focus-visible \{\s*outline: \d+px solid var\(--accent-text\);/);
  assert.deepEqual(FILES.filter((f) => /outline\s*:\s*["']?(none|0)\b/.test(read(f))), []);
});

test("what a form says back is announced", () => {
  const said = (file, role, words) => assert.match(read(`views/${file}.tsx`), new RegExp(`role="${role}"[^\\n]*>\\s*${words}`), `${file}: ${words}`);
  for (const file of ["Join", "Updates", "Bottle"]) said(file, "alert", "\\{errorMsg\\}");
  said("Join", "alert", "\\{bioError\\}");
  said("Join", "alert", "\\{uniformError\\}");
  said("Admin", "alert", "\\{msg\\}");
  said("Join", "status", '\\{uniformStatus === "done" \\?');
  said("Bottle", "status", '\\{status === "success" \\?');
  // A form that is replaced by its thank-you takes the keyboard to it.
  for (const file of ["Join", "Updates"]) assert.match(read(`views/${file}.tsx`), /<h[12] ref=\{takeFocus\} tabIndex=\{-1\}/, file);
  assert.match(CSS, /\.visually-hidden \{/);
});

test("quick taps on anything tappable don't zoom the page", () => {
  const rule = CSS.match(/\n((?:[^\n{}]+,\n)*[^\n{}]+) \{\n  touch-action: manipulation;\n\}/)?.[1] ?? "";
  for (const what of ["a[href]", "button", "input", "select", "textarea", "label", "summary", '[role="button"]']) {
    assert.ok(rule.split(",").map((s) => s.trim()).includes(what), what);
  }
});

test("what moves all the time is CSS, and stops out of sight", () => {
  const views = FILES.filter((f) => f.endsWith(".tsx"));
  assert.deepEqual(views.filter((f) => /repeat:\s*Infinity/.test(read(f))), []);
  // The grain lies still.
  assert.doesNotMatch(CSS, /@keyframes grain|animation: grain/);
  assert.match(CSS, /\[data-paused\] \*[^{]*\{\s*animation-play-state: paused !important;/);
  for (const part of ["Typewriter", "JaguarShark"]) assert.match(read(`components/${part}.tsx`), /useInSight\(/, part);
  for (const part of ["components/FloatingElements", "components/Avatar", "views/Home"]) assert.match(read(`${part}.tsx`), /<Loops\b/, part);
  const loops = read("components/Loops.tsx");
  for (const what of ["IntersectionObserver", "visibilitychange", "data-paused"]) assert.ok(loops.includes(what), what);
});

test("a bottle is opened with a real button that says whether it is open", () => {
  const bottle = read("views/Bottle.tsx");
  assert.match(bottle, /<button type="button" aria-expanded=\{revealed === b\.id\}/);
});

test("the console's answer stays on the screen, and its words can be read", () => {
  const admin = read("views/Admin.tsx");
  assert.match(admin, /<div role="status" style=\{\{[^\n]*position: msg \? "sticky" : "static"/);
  // Only colours that can be read on both of the console's backgrounds.
  assert.doesNotMatch(admin, /color: "var\(--accent\)"|color: "#C0392B"|color: "var\(--seafoam\)"/);
});

test("the quiz, the shark, the crew's links and the photo arrows", () => {
  const quiz = read("views/Quiz.tsx");
  assert.equal(quiz.match(/<h2 ref=\{takeFocus\} tabIndex=\{-1\}/g)?.length, 2);
  assert.match(read("components/JaguarShark.tsx"), /<svg\s+role="img"\s+aria-label="The Jaguar Shark"/);
  assert.match(read("views/Crew.tsx"), /aria-label=\{`\$\{s\.label\}: \$\{s\.typed\}`\}/);
  assert.match(CSS, /\.photo-viewer \.photo-step \{[^}]*bottom:/);
});

test("on a narrow screen the home page's text starts below the banner", () => {
  // The banner ends 101 px down the hero, whose padding is 80 px: 32 px more clears it. Equal
  // spacers above and below leave the text centred wherever there is room.
  assert.match(CSS, /@media \(max-width: 899px\) \{\s*\.hero-section::before,\s*\.hero-section::after \{\s*content: "";\s*flex: 1 1 0;\s*\}\s*\.hero-section::before \{\s*min-height: 32px;/);
});
