import { test } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith("@/")) return next(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
    if (/^\.\/(ThemeProvider|CurtainReveal)$/.test(specifier)) return next(new URL(`../src/components/${specifier.slice(2)}.tsx`, import.meta.url).href, context);
    return next(specifier, context);
  },
});
const { default: Navbar } = await import("../src/components/Navbar.tsx");

test("the menu says whether it is open and which page this is", () => {
  const html = renderToStaticMarkup(createElement(Navbar, { pathname: "/books/" }));
  assert.match(html, /<button[^>]*aria-label="Toggle menu"[^>]*aria-expanded="false"/);
  assert.deepEqual([...html.matchAll(/<a [^>]*href="([^"]+)"[^>]*aria-current="page"/g)].map((m) => m[1]), ["/books/"]);
});

test("the phone menu starts before the row of links runs out of room, and can be scrolled", () => {
  const css = readFileSync(new URL("../src/styles/globals.css", import.meta.url), "utf8");
  // The row needs about 905 px: the links, the name and the space around them.
  assert.ok(Number(css.match(/@media \(max-width: (\d+)px\) \{\s*\.nav-links-desktop/)?.[1]) >= 905);
  assert.match(css, /\.nav-mobile-menu \{[^}]*max-height: calc\(100dvh - 65px\);[^}]*overflow-y: auto;/);
});
