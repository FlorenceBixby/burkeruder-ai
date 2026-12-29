import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import worker from "../reunion-site/worker.js";

const get = (path) => worker.fetch(new Request(`https://reunion.burkeruder.ai${path}`));

test("the reunion page is served fresh, stays out of search, and only talks to our API", async () => {
  const res = await get("/");
  assert.equal(res.status, 200);
  // "no-transform" asks Cloudflare not to add its own script, which the page's policy blocks anyway.
  assert.equal(res.headers.get("Cache-Control"), "no-store, no-transform");
  assert.match(res.headers.get("Content-Security-Policy"), /connect-src https:\/\/burkeruder\.ai;/);
  assert.equal(res.headers.get("X-Frame-Options"), "DENY");
  const html = await res.text();
  assert.match(html, /<meta name="robots" content="noindex">/);
  assert.equal((await get("/anything-else")).status, 404);
});

test("the page's scripts are valid once the template is filled in", async () => {
  const html = await (await get("/")).text();
  // The page is our own template: every script opens and closes with exactly these tags.
  const scripts = html.split("<script").slice(1).map((s) => {
    const start = s.indexOf(">") + 1;
    return { module: s.slice(0, start).includes('type="module"'), code: s.slice(start, s.indexOf("</script>")) };
  });
  assert.equal(scripts.length, 2);
  const plain = scripts.filter((s) => !s.module);
  assert.equal(plain.length, 1);
  for (const { code } of plain) assert.doesNotThrow(() => new vm.Script(code));
});
