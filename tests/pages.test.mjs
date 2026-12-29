import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { renderActionPage, renderConfirmPage } from "../functions/_shared/action-page.ts";
import { agents, repoLink } from "../src/lib/agents.ts";
import { getReadBooks } from "../src/lib/books.ts";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const parse = (policy) => Object.fromEntries(policy.split(";").map((d) => d.trim().split(/\s+/)).map(([name, ...rest]) => [name, rest]));

// The rule for every page: "/*", then one header a line.
const headers = Object.fromEntries(
  read("public/_headers").split(/^\/\*$/m)[1].split("\n").filter((l) => /^ {2}\S/.test(l)).map((l) => { const i = l.indexOf(":"); return [l.slice(2, i), l.slice(i + 1).trim()]; }),
);

test("every page is sent with the headers we rely on", () => {
  assert.equal(headers["X-Frame-Options"], "DENY");
  assert.match(headers["Strict-Transport-Security"], /max-age=\d{7,}/);
  assert.deepEqual(parse(headers["Content-Security-Policy"]), { "base-uri": ["'self'"], "object-src": ["'none'"], "form-action": ["'self'"], "frame-ancestors": ["'none'"] });
  for (const value of Object.values(headers)) assert.ok(value.length < 1900, "Cloudflare drops a longer line");
});

test("the policy being tried out names every outside address the pages load from", () => {
  const policy = parse(headers["Content-Security-Policy-Report-Only"]);
  const allowed = new Set(Object.values(policy).flat().filter((v) => v.startsWith("https://")));
  const files = readdirSync(new URL("../src", import.meta.url), { recursive: true, encoding: "utf8" }).filter((f) => /\.(tsx|astro|css)$/.test(f));
  const loads = files.flatMap((f) => [...read(`src/${f}`).matchAll(/(?:\bfetch\(|\bsrc=\{?|\burl\(|@import )\s*["'`]?(https:\/\/[\w.-]+)/g)].map((m) => m[1]));
  assert.ok(loads.length >= 2, "found the analytics script and the weather");
  for (const host of loads) assert.ok(allowed.has(host), host);
  assert.deepEqual(policy["default-src"], ["'self'"]);
});

test("pages the API makes are locked down the same way", async () => {
  for (const res of [renderActionPage("t", "m", "#888"), renderConfirmPage({ heading: "h", message: "m", buttonLabel: "b", color: "#888", postPath: "/api/crew-action?t=x" })]) {
    assert.deepEqual(parse(res.headers.get("Content-Security-Policy")), {
      "default-src": ["'none'"], "style-src": ["'unsafe-inline'"], "form-action": ["'self'"], "base-uri": ["'none'"], "frame-ancestors": ["'none'"],
    });
    assert.ok(!/<script|<img|<link/i.test(await res.text()));
  }
});

test("agent cards link only to repositories a visitor can open", () => {
  const linked = agents.map(repoLink).filter(Boolean);
  assert.deepEqual([...new Set(linked)], ["https://github.com/FlorenceBixby/burkeruder-ai"]);
});

test("a book list that can't be loaded is told apart from an empty one", async (t) => {
  let answer = () => new Response("<html>Page not found</html>", { status: 404 });
  t.mock.method(globalThis, "fetch", async () => answer());
  t.mock.method(console, "warn", () => {});
  assert.equal(await getReadBooks(), null, "not found");
  answer = () => new Response("<html>Please sign in</html>");
  assert.equal(await getReadBooks(), null, "a page that isn't the list");
  answer = () => { throw new Error("offline"); };
  assert.equal(await getReadBooks(), null, "no answer");
  answer = () => new Response("<rss><channel></channel></rss>");
  assert.deepEqual(await getReadBooks(), []);
  answer = () => new Response("<rss><channel><item><title><![CDATA[A Book]]></title><author_name>Someone</author_name></item></channel></rss>");
  assert.equal((await getReadBooks())[0].title, "A Book");
});
