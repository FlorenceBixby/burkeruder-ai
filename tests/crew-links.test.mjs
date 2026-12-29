import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { crewLinks, visible } from "../src/lib/crew-links.ts";
import CrewLinks from "../src/components/CrewLinks.tsx";

const goesTo = (member) => Object.fromEntries(crewLinks(member).map((l) => [l.key, l.goesTo]));
const draw = (member) => renderToStaticMarkup(createElement(CrewLinks, { member }));

test("handles and full addresses both lead to the right profile", () => {
  assert.deepEqual(goesTo({ site_url: "https://example.com/me", twitter: "@ned", github: "ned", linkedin: "ned-p", discord: "123", instagram: "@ned" }), {
    site_url: "https://example.com/me", twitter: "https://x.com/ned", github: "https://github.com/ned",
    linkedin: "https://linkedin.com/in/ned-p", discord: "https://discord.com/users/123", instagram: "https://instagram.com/ned",
  });
  // The form's own example, and addresses as people copy them.
  for (const v of ["linkedin.com/in/ned", "https://www.linkedin.com/in/ned", "https://uk.linkedin.com/in/ned/"]) {
    assert.equal(goesTo({ linkedin: v }).linkedin.replace(/\/$/, ""), "https://linkedin.com/in/ned", v);
  }
  assert.equal(goesTo({ github: "https://github.com/ned" }).github, "https://github.com/ned");
  assert.equal(goesTo({ twitter: "https://twitter.com/ned" }).twitter, "https://x.com/ned");
  assert.equal(goesTo({ instagram: "www.instagram.com/ned/" }).instagram.replace(/\/$/, ""), "https://instagram.com/ned");
});

test("nothing but a plain web address is ever a link", () => {
  for (const v of ["javascript:alert(1)", "JaVaScript:alert(1)", " javascript:alert(1)", "data:text/html,x", "vbscript:x", "file:///etc/passwd", "not an address", "https://burkeruder.ai@evil.example/", "https://a:b@evil.example/"]) {
    assert.equal(goesTo({ site_url: v }).site_url, null, v);
  }
});

test("a profile link can't lead to another site", () => {
  for (const key of ["twitter", "github", "linkedin", "discord", "instagram"]) {
    for (const v of ["https://evil.example/x", "//evil.example", "https://github.com.evil.example/x", "https://evil.example/linkedin.com/in/x", "../../x", "x\\..\\..\\y", "x?next=https://evil.example", "x#y"]) {
      const to = goesTo({ [key]: v })[key];
      assert.equal(to, null, `${key}: ${v} -> ${to}`);
    }
  }
});

test("a field left empty isn't listed", () => {
  assert.deepEqual(crewLinks({ site_url: null, github: "", twitter: undefined }), []);
});

test("hidden characters are spelled out", () => {
  assert.equal(visible("https://a.example/\u202Egpj.exe"), "https://a.example/[U+202E]gpj.exe");
  assert.equal(visible("a\u200Bb\u0000c\u2028"), "a[U+200B]b[U+0000]c[U+2028]");
  assert.equal(visible("Zoë 🌊"), "Zoë 🌊");
});

test("the captain sees what was typed and where it really goes, as text only", () => {
  const html = draw({ site_url: "https://аpple.com/\u202Egpj", github: "<img src=x onerror=alert(1)>", linkedin: "https://evil.example/in/x", twitter: "@ned" });
  assert.ok(!/<a\b|href|<img|<script|\son\w+=/i.test(html.replace(/&lt;img src=x onerror=alert\(1\)&gt;/g, "")), html);
  assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;"));
  assert.ok(!html.includes("\u202E"));
  // A look-alike letter gives itself away in the real address.
  assert.ok(html.includes("https://xn--pple-43d.com/%E2%80%AEgpj"), html);
  assert.match(html, /<div>X \/ Twitter: @ned<\/div><div>(?:&nbsp;|\u00a0){2}goes to https:\/\/x\.com\/ned<\/div>/);
  assert.match(html, /https:\/\/evil\.example\/in\/x.*?won(&#x27;|')t be a link/s);
  assert.equal(draw({}), "");
});
