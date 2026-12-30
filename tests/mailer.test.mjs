import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

// Stand-ins for what only Cloudflare provides. Nothing is sent.
const stand = (source) => ({ url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true });
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "cloudflare:email") return stand("export class EmailMessage { constructor(from, to, raw) { Object.assign(this, { from, to, raw }); } }");
    if (specifier === "cloudflare:workers") return stand("export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }");
    return next(specifier, context);
  },
});
const { default: mailer, MailCount } = await import("../workers/mailer/index.ts");

function setup(t, { fails = () => false, off = false, thrown } = {}) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 1, 12) });
  const logged = [];
  t.mock.method(console, "error", (line) => logged.push(String(line)));
  const kept = new Map();
  const count = new MailCount({ storage: { get: async (k) => structuredClone(kept.get(k)), put: async (k, v) => void kept.set(k, structuredClone(v)) } }, {});
  const sent = [];
  const send = async (m) => {
    if (fails()) throw thrown !== undefined ? thrown : Object.assign(new Error("could not deliver to ned@example.test"), { code: "E_DELIVERY_FAILED" });
    sent.push({ to: m.to, raw: await new Response(m.raw).text() });
  };
  const env = { COUNT: { idFromName: (n) => n, get: () => count }, ...(off ? {} : { SEND_EMAIL: { send } }) };
  const post = async (body) => (await mailer.fetch(new Request("https://mailer/send", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }), env)).status;
  const mail = (to, more) => post({ to, toName: "Ned", subject: "Hello", text: "Hi", html: "<p>Hi</p>", ...more });
  const note = (to = "burke.ruder@gmail.com") => mail(to, { kind: "crew-note" });
  return { sent, post, mail, note, kept, logged };
}

test("one address gets no more than 3 a day, however it is written", async (t) => {
  const { mail, sent } = setup(t);
  for (const to of ["ned@example.test", "NED@example.test", "Ned@Example.test"]) assert.equal(await mail(to), 200);
  assert.equal(await mail("ned@example.test"), 429);
  assert.equal(await mail("klaus@example.test"), 200);
  assert.equal(sent.length, 4);
  t.mock.timers.tick(24 * 60 * 60 * 1000);
  assert.equal(await mail("ned@example.test"), 200);
});

test("visitors' mail stops at 80 a day, and crew notes have 20 of their own", async (t) => {
  const { mail, note, sent, kept, logged } = setup(t);
  // A visitor typing the captain's address uses the visitors' room, not the notes'.
  for (let i = 0; i < 3; i++) assert.equal(await mail("burke.ruder@gmail.com", { kind: "signup" }), 200);
  assert.equal(await mail("burke.ruder@gmail.com", { kind: "signup" }), 429);
  for (let i = 0; i < 77; i++) assert.equal(await mail(`crew${i}@example.test`), 200);
  assert.equal(await mail("one-more@example.test"), 429);
  assert.deepEqual(logged, []);
  for (let i = 0; i < 20; i++) assert.equal(await note(), 200);
  assert.equal(await note(), 429);
  assert.deepEqual(logged, ["A crew note was dropped: today's 20 are used."]);
  assert.equal(sent.length, 100);
  t.mock.timers.tick(24 * 60 * 60 * 1000);
  assert.equal(await mail("one-more@example.test"), 200);
  assert.equal(await note(), 200);
  assert.equal(JSON.stringify([...kept.values()]).includes("crew1@"), false, "yesterday's addresses are not kept");
});

test("only a note to the captain counts as a note", async (t) => {
  const { note } = setup(t);
  for (let i = 0; i < 3; i++) assert.equal(await note("ned@example.test"), 200);
  assert.equal(await note("ned@example.test"), 429);
});

test("a send that fails uses nothing up", async (t) => {
  let failing = true;
  const { mail, note, logged } = setup(t, { fails: () => failing });
  for (let i = 0; i < 25; i++) assert.equal(await note(), 502);
  for (let i = 0; i < 5; i++) assert.equal(await mail("ned@example.test"), 502);
  assert.ok(logged.includes("A crew note was dropped: it could not be sent. E_DELIVERY_FAILED"), logged[0]);
  failing = false;
  for (let i = 0; i < 3; i++) assert.equal(await mail("ned@example.test"), 200);
  for (let i = 0; i < 20; i++) assert.equal(await note(), 200);
});

test("only the error's code is logged, never its text", async (t) => {
  const { mail, note, logged } = setup(t, { fails: () => true });
  await mail("ned@example.test");
  await note();
  assert.deepEqual(logged, ["A mail could not be sent. E_DELIVERY_FAILED", "A crew note was dropped: it could not be sent. E_DELIVERY_FAILED"]);
});

test("a code that isn't a plain code is not logged either", async (t) => {
  for (const thrown of [{ code: "no such ned@example.test" }, {}, null, "ned@example.test"]) {
    const { mail, logged } = setup(t, { fails: () => true, thrown });
    assert.equal(await mail("ned@example.test"), 502);
    assert.deepEqual(logged, ["A mail could not be sent. (no code)"]);
    t.mock.reset();
  }
});

test("switched off, it says so, counts nothing and notes a lost crew note", async (t) => {
  const { mail, note, kept, logged } = setup(t, { off: true });
  assert.equal(await mail("ned@example.test"), 503);
  assert.deepEqual(logged, []);
  assert.equal(await note(), 503);
  assert.deepEqual(logged, ["A crew note was dropped: mail is switched off."]);
  assert.equal(kept.size, 0);
});

// The words of a heading, unfolded and decoded as a mail program would.
function heading(raw, name) {
  const unfolded = raw.split("\r\n\r\n")[0].replace(/\r\n /g, " ");
  const line = unfolded.split("\r\n").find((l) => l.startsWith(`${name}: `)).slice(name.length + 2);
  return line.replace(/\?= =\?UTF-8\?B\?/g, "?==?UTF-8?B?").replace(/(?:=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=)+/g, (words) =>
    [...words.matchAll(/\?B\?([^?]+)\?=/g)].map((m) => Buffer.from(m[1], "base64").toString("utf8")).join(""));
}

test("names and subjects arrive as they were written", async (t) => {
  const { mail, sent } = setup(t);
  const long = "José Ñandú 🐠 ".repeat(8).trim();
  await mail("a@example.test", { toName: "Ruder, Burke", subject: "Plain words" });
  await mail("b@example.test", { toName: "José", subject: `New crew application: ${long}` });
  await mail("c@example.test", { toName: 'Ned "The \\ Kid" <x>', subject: "=?UTF-8?B?aGk=?=" });
  assert.equal(heading(sent[0].raw, "To"), '"Ruder, Burke" <a@example.test>');
  assert.equal(heading(sent[0].raw, "Subject"), "Plain words");
  assert.equal(heading(sent[1].raw, "To"), "José <b@example.test>");
  assert.equal(heading(sent[1].raw, "Subject"), `New crew application: ${long}`);
  assert.equal(heading(sent[2].raw, "To"), '"Ned \\"The \\\\ Kid\\" <x>" <c@example.test>');
  assert.notEqual(heading(sent[2].raw, "Subject"), "hi");
  for (const { raw } of sent) {
    const head = raw.split("\r\n\r\n")[0];
    assert.match(head, /^[\x20-\x7e\r\n]*$/);
    assert.ok(head.split("\r\n").every((line) => line.length <= 998));
    for (const word of head.match(/=\?UTF-8\?B\?[^?]*\?=/g) ?? []) assert.ok(word.length <= 75, word);
  }
});

test("a request is for one address, and each heading stays on one line", async (t) => {
  const { mail, post, sent } = setup(t);
  for (const to of [undefined, "", "not an address", "a@example.test, b@example.test", "a@example.test\r\nBcc: b@example.test", ["a@example.test"]]) assert.equal(await mail(to), 400, String(to));
  assert.equal(await mail("a@example.test", { subject: "" }), 400);
  assert.equal(await post("not json"), 400);
  assert.equal(await post("null"), 400);
  assert.equal(sent.length, 0);
  assert.equal(await mail("a@example.test", { subject: "Hi\r\nX-Extra: 1", toName: "Ned\nX-Other: <2>" }), 200);
  const headings = sent[0].raw.split("\r\n\r\n")[0].split(/\r?\n/);
  assert.ok(!headings.some((line) => line.startsWith("X-")), sent[0].raw);
});

test("every mail has its own Message-ID", async (t) => {
  const { mail, sent } = setup(t);
  await mail("a@example.test");
  await mail("b@example.test");
  const ids = sent.map((m) => m.raw.match(/^Message-ID: <[^<>@\s]+@burkeruder\.ai>\r$/m)?.[0]);
  assert.ok(ids[0] && ids[1] && ids[0] !== ids[1], sent[0].raw);
});

test("only the site's own binding reaches the mailer", () => {
  const config = readFileSync(new URL("../workers/mailer/wrangler.toml", import.meta.url), "utf8");
  assert.match(config, /^workers_dev = false$/m);
  assert.match(config, /^preview_urls = false$/m);
});
