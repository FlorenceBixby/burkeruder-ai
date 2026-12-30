import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { renderActionPage, renderConfirmPage } from "../functions/_shared/action-page.ts";
import { agents, repoLink } from "../src/lib/agents.ts";
import { getReadBooks } from "../src/lib/books.ts";
import { allows, contentPolicy, fillPolicy, inlineCountProblems, livePageProblems, pageHeaders, parsePolicy, policyProblems } from "../scripts/content-policy.mjs";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
const headersFile = read("public/_headers");
const headers = pageHeaders(headersFile);

test("every page is sent with the headers we rely on", () => {
  const named = (name) => headers.filter(([n]) => n === name).map(([, value]) => value);
  assert.deepEqual(named("X-Frame-Options"), ["DENY"]);
  assert.match(named("Strict-Transport-Security")[0], /max-age=\d{7,}/);
  assert.deepEqual(parsePolicy(named("Content-Security-Policy")[0]), { "base-uri": ["'self'"], "object-src": ["'none'"], "form-action": ["'self'"], "frame-ancestors": ["'none'"] });
});

test("the policy on what pages load allows only what they need", () => {
  assert.deepEqual(contentPolicy(headersFile), {
    "default-src": ["'self'"],
    "script-src": ["'self'", "'inline-scripts'", "https://static.cloudflareinsights.com"],
    "style-src": ["'self'", "'unsafe-inline'"],
    "style-src-elem": ["'self'", "'inline-styles'"],
    "style-src-attr": ["'unsafe-inline'"],
    "img-src": ["'self'", "data:", "https://i.gr-assets.com"],
    "connect-src": ["'self'", "https://cloudflareinsights.com", "https://api.open-meteo.com"],
  });
});

test("the source loads only from addresses the policy lists for that use", () => {
  const files = readdirSync(new URL("../src", import.meta.url), { recursive: true, encoding: "utf8" }).filter((f) => /\.(tsx?|astro|css)$/.test(f));
  const policy = contentPolicy(headersFile);
  let found = 0;
  for (const f of files) {
    if (f === "lib/books.ts") continue; // runs in the build, not in the browser
    for (const [, how, address] of read(`src/${f}`).matchAll(/(\bfetch\(|<script\b[^>]*\ssrc=|<img\b[^>]*\ssrc=\{?|\burl\()\s*["'`]?(https?:\/\/[\w.-]+)/g)) {
      const directive = how.startsWith("fetch") ? "connect-src" : how.startsWith("<script") ? "script-src" : "img-src";
      assert.ok(allows(policy, directive, address), `${f}: ${directive} ${address}`);
      found++;
    }
  }
  assert.equal(found, 2, "the analytics script and the weather");
});

test("the build's hashes cover the pages, and what the policy would stop is named", () => {
  const page = '<script>go()</script><style>a{}</style><script src="/a.js"></script><p style="color:red">x</p><img src="/b.webp" srcset="/b.webp 1w, /c.webp 2w">';
  const built = fillPolicy(headersFile, { "index.html": page, "other.html": "<script>other()</script>" });
  const problems = (html, file = built, name = "index.html") => policyProblems(file, { [name]: html });
  assert.deepEqual(problems(page), []);
  assert.deepEqual(problems("<script>other()</script>"), [], "a page change keeps the first page's policy, so it holds every page's hashes");
  assert.equal(contentPolicy(built)["script-src"].length, 4);

  for (const [html, expected] of [
    ["<script>go() </script>", /no hash for the inline script "go\(\)"/],
    ["<script data-x='>' >later()</script>", /no hash for the inline script "later\(\)"/],
    ["<style>b{}</style>", /no hash for the inline style/],
    ['<script type="module">go()</script>', /an inline module script/],
    ['<script src="https://cdn.example/x.js"></script>', /script-src doesn't list https:\/\/cdn\.example/],
    ['<script src="//cdn.example/x.js"></script>', /script-src/],
    ['<script src="data:text/javascript,x"></script>', /script-src/],
    ['<img src="https://cloudflareinsights.com/x.png">', /img-src/],
    ['<img src="/a.png" srcset="/a.png 1w, https://pics.example/a.png 2w">', /img-src doesn't list https:\/\/pics/],
    ['<div style="background:url(&quot;https://pics.example/a.png&quot;)"></div>', /img-src/],
    ['<link rel="stylesheet" href="https://fonts.example/a.css">', /style-src-elem/],
    ['<iframe src="https://video.example/1"></iframe>', /frame-src/],
    ['<a href="#" onclick="go()">x</a>', /onclick/],
    ['<a href="javascript:go()">x</a>', /javascript:/],
  ]) {
    assert.match(problems(html).join("\n"), expected, html);
  }
  assert.match(problems("@font-face{src:url(https://fonts.example/a.woff2)}", built, "a.css")[0], /font-src/);
  assert.equal(problems(page, headersFile).length, 2, "the marks were never replaced");
  assert.match(problems(page, built.replace("img-src", `img-src ${"x".repeat(2000)}`))[0], /too long/);
  assert.match(problems(page, "/*\n  X-Frame-Options: DENY\n")[0], /no policy/);
  // Named report-only it is still kept complete, so it can be switched either way.
  assert.deepEqual(problems(page, built.replace("Policy: default", "Policy-Report-Only: default")), []);
});

test("a live page is held to every policy it comes with", () => {
  const page = '<script>go()</script><script src="/a.js"></script><p style="color:red">x</p><img src="/b.webp">';
  const ours = pageHeaders(fillPolicy(headersFile, { "index.html": page })).filter(([name]) => name === "Content-Security-Policy").map(([, value]) => value).join(", ");
  const stopped = (extra, html = page) => livePageProblems(new Headers({ "Content-Security-Policy": extra ? `${ours}, ${extra}` : ours }), html);
  // These stop nothing on this page.
  for (const extra of ["", "base-uri 'self'; frame-ancestors 'none'", "default-src * 'unsafe-inline'", "script-src https: 'unsafe-inline'", "connect-src 'none'", "upgrade-insecure-requests"]) {
    assert.deepEqual(stopped(extra), [], extra);
  }
  for (const [extra, expected] of [
    ["script-src 'none'", /inline script/], ["default-src 'none'", /inline script/], ["default-src 'self'", /inline script/],
    ["script-src 'unsafe-inline'", /doesn't list \/a\.js/], ["script-src 'self' 'unsafe-inline' 'nonce-x'", /inline script/],
    ["style-src 'self'", /style="…"/], ["style-src-attr 'none'", /style="…"/], ["img-src 'none'", /img-src doesn't list \/b\.webp/],
  ]) {
    assert.match(stopped(extra).join("\n"), expected, extra);
  }
  assert.match(stopped("base-uri 'self'", page + '<a onclick="go()">x</a>').join(), /onclick/);
});

test("a new inline script or style is noticed, and the message says where to allow it", () => {
  const pages = (scripts, styles) => ({
    "index.html": Array.from({ length: scripts }, (_, i) => `<script>go(${i})</script>`).join("") + "<script src='/a.js'></script>",
    "other.html": "<script>go(0)</script>" + Array.from({ length: styles }, (_, i) => `<style>a${i}{}</style>`).join(""),
    "a.css": "a{}",
  });
  assert.deepEqual(inlineCountProblems(pages(3, 2)), [], "the same one on two pages counts once");
  for (const [scripts, styles, expected] of [
    [4, 2, /4 different inline scripts, not 3.*INLINE_COUNTS in scripts\/content-policy\.mjs.*"go\(3\)"/s],
    [2, 2, /2 different inline scripts, not 3/],
    [3, 3, /3 different inline styles, not 2.*"a2\{\}"/s],
  ]) {
    const problems = inlineCountProblems(pages(scripts, styles));
    assert.equal(problems.length, 1);
    assert.match(problems[0], expected);
  }
});

test("pages the API makes are locked down the same way", async () => {
  for (const res of [renderActionPage("t", "m", "#888"), renderConfirmPage({ heading: "h", message: "m", buttonLabel: "b", color: "#888", postPath: "/api/crew-action?t=x" })]) {
    assert.deepEqual(parsePolicy(res.headers.get("Content-Security-Policy")), {
      "default-src": ["'none'"], "style-src": ["'unsafe-inline'"], "form-action": ["'self'"], "base-uri": ["'none'"], "frame-ancestors": ["'none'"],
    });
    assert.ok(!/<script|<img|<link/i.test(await res.text()));
  }
});

test("agent cards link only to repositories a visitor can open", () => {
  const source = { kind: "github-actions", repo: "o/r", workflow: "w.yml" };
  assert.equal(repoLink({ source }), "https://github.com/o/r");
  assert.equal(repoLink({ source: { ...source, private: true } }), undefined);
  assert.deepEqual(agents.map(repoLink).filter(Boolean), [], "no agent runs from a public repository today");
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
  const cover = async (src) => {
    answer = () => new Response(`<rss><channel><item><title>A Book</title><description><![CDATA[<img src="${src}">]]></description></item></channel></rss>`);
    return (await getReadBooks())[0].imageUrl;
  };
  assert.equal(await cover("https://i.gr-assets.com/images/S/compressed.photo.goodreads.com/books/1l/2._SY75_.jpg"), "https://i.gr-assets.com/images/S/compressed.photo.goodreads.com/books/1l/2._SX150_.jpg");
  assert.equal(await cover("https://elsewhere.example/goodreads.jpg"), "", "a cover the pages may not load is left out");
});
