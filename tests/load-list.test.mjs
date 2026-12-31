import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadList } from "../src/lib/load-list.ts";

test("anything but a list is a failure to load, not an empty list", async (t) => {
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  const answers = (status, body) => { globalThis.fetch = async () => new Response(body, { status }); };

  answers(200, '[{"id":"1"}]');
  assert.deepEqual(await loadList("/api/log"), [{ id: "1" }]);
  answers(200, "[]");
  assert.deepEqual(await loadList("/api/log"), []);
  for (const [status, body] of [[500, '{"error":"x"}'], [500, "[]"], [200, '{"error":"x"}'], [200, "null"], [200, '"text"'], [200, "<html>"]]) {
    answers(status, body);
    await assert.rejects(loadList("/api/log"), `${status} ${body}`);
  }
});

test("the log and the crew page say when they can't be loaded", () => {
  for (const view of ["Log", "Crew"]) {
    const source = readFileSync(new URL(`../src/views/${view}.tsx`, import.meta.url), "utf8");
    assert.match(source, /loadList</, view);
    assert.match(source, /role="alert"[^\n]*>\s*The [a-z ]+ couldn't be loaded\. Please try again later\./, view);
  }
});
