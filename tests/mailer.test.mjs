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

function setup(t) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 1, 12) });
  const kept = new Map();
  const count = new MailCount({ storage: { get: async (k) => structuredClone(kept.get(k)), put: async (k, v) => void kept.set(k, structuredClone(v)) } }, {});
  const sent = [];
  const env = { SEND_EMAIL: { send: async (m) => sent.push({ to: m.to, raw: await new Response(m.raw).text() }) }, COUNT: { idFromName: (n) => n, get: () => count } };
  const post = async (body) => (await mailer.fetch(new Request("https://mailer/send", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }), env)).status;
  const mail = (to, more) => post({ to, toName: "Ned", subject: "Hello", text: "Hi", html: "<p>Hi</p>", ...more });
  return { sent, post, mail, kept };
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

test("the captain's own notes have more room, and everything stops at 100 a day", async (t) => {
  const { mail, sent, kept } = setup(t);
  for (let i = 0; i < 20; i++) assert.equal(await mail("burke.ruder@gmail.com"), 200);
  assert.equal(await mail("burke.ruder@gmail.com"), 429);
  for (let i = 0; i < 80; i++) assert.equal(await mail(`crew${i}@example.test`), 200);
  assert.equal(await mail("one-more@example.test"), 429);
  assert.equal(sent.length, 100);
  t.mock.timers.tick(24 * 60 * 60 * 1000);
  assert.equal(await mail("one-more@example.test"), 200);
  assert.equal(JSON.stringify([...kept.values()]).includes("crew1@"), false, "yesterday's addresses are not kept");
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
