import { test } from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { createHash } from "node:crypto";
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

test("the page loads its animation library from itself, and nothing from another script host", async () => {
  const page = await get("/");
  assert.match(page.headers.get("Content-Security-Policy"), /script-src 'self' 'unsafe-inline';/);
  const html = await page.text();
  const path = html.match(/import \{ animate, stagger, inView, scroll, spring \} from '([^']+)'/)[1];
  assert.equal(path, "/motion-11.18.2.js");

  const res = await get(path);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("Content-Type"), /^text\/javascript/);
  assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
  assert.match(res.headers.get("Cache-Control"), /immutable/);
  const body = await res.text();
  assert.match(body, /Copyright \(c\) 2024 \[Motion\]/);
  assert.match(body, /Copyright \(c\) 2018 Framer B\.V\./);
  assert.match(body, /Permission is hereby granted/);
  // Below our license note it is, byte for byte, the file cdn.jsdelivr.net/npm/motion@11.18.2/+esm.
  const library = body.slice(body.indexOf("/**\n * Bundled by jsDelivr"));
  assert.equal(createHash("sha256").update(library).digest("hex"), "50c82ad0ae50469a517f93378d688137f8ca5ad955e9ec80c2393d01fafadab4");
});
