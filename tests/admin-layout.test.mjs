import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Nothing here can measure a page, so this only holds on to the styles that were measured in a
// browser: a long word wraps, and the buttons keep their place.
test("the captain's lists let a long word wrap beside the buttons", () => {
  const src = readFileSync(new URL("../src/views/Admin.tsx", import.meta.url), "utf8");
  assert.ok(src.includes(`maxWidth: "900px", margin: "0 auto", overflowWrap: "anywhere"`), "the page");
  assert.equal(src.match(/alignItems: "flex-start", flex: "1 1 260px", minWidth: 0 \}\}/g)?.length, 2, "both crew lists");
  assert.equal(src.match(/<div style=\{\{ minWidth: 0 \}\}>/g)?.length, 2, "both text columns");
});
