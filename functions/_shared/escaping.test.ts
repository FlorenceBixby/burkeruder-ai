import { test } from "node:test";
import assert from "node:assert/strict";
import { escapeHtml, headerSafe, httpUrlOrEmpty } from "./html.ts";
import { buildApplicantEmail } from "./crew-email.ts";
import { renderActionPage } from "./action-page.ts";

const PAYLOAD = `<img src=x onerror=alert(1)><script>alert("x")</script>"'\``;

test("escapeHtml neutralises tags, quotes and backticks", () => {
  const out = escapeHtml(PAYLOAD);
  assert.ok(!/[<>"'`]/.test(out), out);
  assert.equal(escapeHtml(null), "");
});

test("headerSafe removes CR/LF so headers cannot be injected", () => {
  const out = headerSafe("Bob\r\nBcc: attacker@evil.test\nX: y");
  assert.ok(!/[\r\n]/.test(out));
});

test("httpUrlOrEmpty only passes http(s)", () => {
  assert.equal(httpUrlOrEmpty("javascript:alert(1)"), "");
  assert.equal(httpUrlOrEmpty("data:text/html,<script>"), "");
  assert.equal(httpUrlOrEmpty("not a url"), "");
  assert.equal(httpUrlOrEmpty("https://example.org/a.png"), "https://example.org/a.png");
});

test("applicant email: every submitted field is escaped, no injected markup survives", () => {
  const mail = buildApplicantEmail({
    name: PAYLOAD, role: PAYLOAD, bio: PAYLOAD, email: PAYLOAD, twitter: PAYLOAD,
    photoSrc: `https://img.test/a.png" onerror="alert(1)`,
    approveUrl: "https://burkeruder.ai/api/crew-action?t=a",
    rejectUrl: "https://burkeruder.ai/api/crew-action?t=b",
  });
  assert.ok(!mail.html.includes("<script"));
  assert.ok(!mail.html.includes("<img src=x"));
  assert.ok(!mail.html.includes('onerror="'));
  // Only the two links and the (validated) photo are allowed to introduce attributes we control.
  assert.equal((mail.html.match(/<a /g) || []).length, 2);
});

test("applicant email: subject cannot carry header injection", () => {
  const mail = buildApplicantEmail({
    name: "Eve\r\nBcc: attacker@evil.test", role: "r",
    approveUrl: "https://burkeruder.ai/a", rejectUrl: "https://burkeruder.ai/b",
  });
  assert.ok(!/[\r\n]/.test(mail.subject));
});

test("applicant email: a javascript: photo URL is dropped", () => {
  const mail = buildApplicantEmail({
    name: "n", role: "r", photoSrc: "javascript:alert(1)",
    approveUrl: "https://burkeruder.ai/a", rejectUrl: "https://burkeruder.ai/b",
  });
  assert.ok(!mail.html.includes("<img"));
});

test("action page escapes the applicant's name and role", async () => {
  const res = renderActionPage("Welcome Aboard", `${PAYLOAD} has been approved as ${PAYLOAD}`, "#2d6a4f");
  const body = await res.text();
  assert.ok(!body.includes("<script>alert"));
  assert.ok(!body.includes("<img src=x"));
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
});

test("action page ignores a non-hex colour", async () => {
  const body = await renderActionPage("t", "m", 'red;"><script>').text();
  assert.ok(!body.includes("<script>"));
});

test("applicant email: plain-text part cannot start a new MIME part", () => {
  const evil = "hi\r\n------CFBoundary123\r\nContent-Type: text/html\r\n\r\n<b>fake</b>";
  const mail = buildApplicantEmail({
    name: evil, role: evil, bio: evil,
    approveUrl: "https://burkeruder.ai/a", rejectUrl: "https://burkeruder.ai/b",
  });
  const userLines = mail.text.split("\n");
  assert.ok(!mail.text.includes("\r"));
  assert.ok(!userLines.some((l) => l.startsWith("--")), "a submitted line begins with a MIME boundary marker");
  assert.ok(!userLines.some((l) => l.toLowerCase().startsWith("content-type:")));
});

test("applicant email: escaped text is actually present (no over-stripping)", () => {
  const mail = buildApplicantEmail({
    name: "A & B <C>", role: "r", approveUrl: "https://burkeruder.ai/a?x=1&y=2", rejectUrl: "https://burkeruder.ai/b",
  });
  assert.ok(mail.html.includes("A &amp; B &lt;C&gt;"));
  assert.ok(mail.html.includes("x=1&amp;y=2"));
});
