// package.json overrides the selector libraries under svgo. The site build does not
// call svgo, so this is what proves they still work together.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

// svgo comes with astro, so resolve it from there.
const { optimize } = createRequire(import.meta.resolve("astro/package.json"))("svgo");

const svg = (style) =>
  `<svg xmlns="http://www.w3.org/2000/svg"><style>${style}</style><g><rect class="a" fill="red" width="1" height="1"/><circle r="1" fill="red"/></g></svg>`;

test("svgo removes attributes by selector", () => {
  const out = optimize(svg(""), {
    plugins: [{ name: "removeAttributesBySelector", params: { selector: "g > rect.a", attributes: ["fill"] } }],
  }).data;
  assert.match(out, /<rect class="a" width="1"/);
  assert.match(out, /<circle r="1" fill="red"/);
});

test("svgo inlines styles by selector", () => {
  const out = optimize(svg("rect + circle{stroke:blue}"), { plugins: ["inlineStyles"] }).data;
  assert.match(out, /<circle[^>]*stroke:\s*blue/);
  assert.doesNotMatch(out, /<style/);
});
