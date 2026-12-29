import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import worker from "../reunion-site/worker.js";

const get = (path) => worker.fetch(new Request(`https://reunion.burkeruder.ai${path}`));

test("the reunion page is served fresh, stays out of search, and only talks to our API", async () => {
  const res = await get("/");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Cache-Control"), "no-store");
  assert.match(res.headers.get("Content-Security-Policy"), /connect-src https:\/\/burkeruder\.ai;/);
  assert.equal(res.headers.get("X-Frame-Options"), "DENY");
  const html = await res.text();
  assert.match(html, /<meta name="robots" content="noindex">/);
  assert.equal((await get("/anything-else")).status, 404);
});

test("the page's scripts are valid once the template is filled in", async () => {
  const html = await (await get("/")).text();
  const scripts = [...html.matchAll(/<script(?: type="(\w+)")?>([\s\S]*?)<\/script>/g)];
  assert.equal(scripts.length, 2);
  const plain = scripts.filter((s) => s[1] !== "module");
  assert.equal(plain.length, 1);
  for (const [, , code] of plain) assert.doesNotThrow(() => new vm.Script(code));
});
