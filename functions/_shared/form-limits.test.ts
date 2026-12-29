import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { call, fakeD1 } from "./fake-d1.ts";
import { checkRateLimit, returnTry, visitorKey } from "./rate-limit.ts";
import { text, tooLong } from "./input.ts";
import { onRequest as subscribe } from "../api/subscribe.ts";
import { onRequest as crew } from "../api/crew.ts";
import { onRequest as bottle } from "../api/bottle.ts";
import { onRequest as admin } from "../api/admin.ts";
import { onRequest as log } from "../api/log.ts";
import { onRequestPost as uniform } from "../api/uniform.ts";
import { onRequestPost as transformBio } from "../api/transform-bio.ts";

const SCHEMA = readFileSync(new URL("../../schema.sql", import.meta.url), "utf8")
  // Columns the crew form writes that this copy of the schema may not list yet.
  .replace(/(CREATE TABLE IF NOT EXISTS crew \([^;]*?)\n\);/, (whole, body: string) =>
    ["twitter", "github", "linkedin", "discord", "instagram", "email"].reduce(
      (sql, c) => (new RegExp(`\\n\\s*${c} `).test(sql) ? sql : `${sql},\n  ${c} TEXT`), body) + "\n);");

const TOKEN = "test-admin-token";
// One real pixel.
const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function setup() {
  const { d1, raw } = fakeD1(SCHEMA);
  const mails: unknown[] = [];
  const stored = new Map<string, unknown>();
  const env = {
    DB: d1,
    ADMIN_TOKEN: TOKEN,
    FAL_KEY: "k",
    ANTHROPIC_API_KEY: "k",
    MAILER: { fetch: async (_u: string, init: { body: string }) => { mails.push(JSON.parse(init.body)); return new Response("{}"); } },
    PHOTOS: { put: async (k: string, v: unknown) => { stored.set(k, v); }, head: async (k: string) => stored.get(k) ?? null },
    AI: { run: async () => ({ response: "no" }) },
  };
  const rows = (t: string) => (raw.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
  const spent = () => (raw.prepare("SELECT COALESCE(SUM(count), 0) AS n FROM spend_counters").get() as { n: number }).n;
  return { env, raw, mails, stored, rows, spent };
}

const post = (path: string, body: unknown, ip = "203.0.113.1", headers: Record<string, string> = {}) =>
  new Request(`https://burkeruder.ai/api/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip, ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const form = (path: string, fields: Record<string, string | Blob>, ip = "203.0.113.1") => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v as string);
  return new Request(`https://burkeruder.ai/api/${path}`, { method: "POST", headers: { "CF-Connecting-IP": ip }, body: fd });
};

test("visitors: IPv4 by address, IPv6 by /64 network", () => {
  assert.equal(visitorKey("203.0.113.9"), "203.0.113.9");
  assert.equal(visitorKey("2001:db8:1:2:aaaa::1"), "2001:db8:1:2::/64");
  assert.equal(visitorKey("2001:0DB8:0001:0002:ffff:ffff:ffff:ffff"), "2001:db8:1:2::/64");
  assert.notEqual(visitorKey("2001:db8:1:3::1"), visitorKey("2001:db8:1:2::1"));
  assert.equal(visitorKey("2001:db8::1"), "2001:db8:0:0::/64");
  assert.equal(visitorKey("::ffff:203.0.113.9"), "203.0.113.9");
  for (const junk of ["", null, undefined]) assert.equal(visitorKey(junk), "unknown");
  assert.equal(visitorKey("1::2::3"), "1::2::3", "a malformed address still counts as itself");
});

test("the limit holds when requests arrive together, starts over after an hour, and gives tries back", async () => {
  const { env, raw } = setup();
  const got = await Promise.all(Array.from({ length: 30 }, (_, i) => checkRateLimit(env.DB, `2001:db8:1:2::${i + 1}`, "x", 5)));
  assert.equal(got.filter(Boolean).length, 5);
  await returnTry(env.DB, "2001:db8:1:2::99", "x");
  assert.equal(await checkRateLimit(env.DB, "2001:db8:1:2::1", "x", 5), true);
  assert.equal(await checkRateLimit(env.DB, "2001:db8:1:2::1", "x", 5), false);
  raw.exec("UPDATE rate_limits SET window_start = window_start - 3601");
  assert.equal(await checkRateLimit(env.DB, "2001:db8:1:2::1", "x", 5), true);
  assert.equal((raw.prepare("SELECT count FROM rate_limits").get() as { count: number }).count, 1);
});

test("text helpers: line breaks count once, non-text is empty, the first long field is named", () => {
  assert.equal(text(" a\r\nb "), "a\nb");
  for (const v of [undefined, null, 5, {}, ["a"]]) assert.equal(text(v), "");
  assert.equal(tooLong([["A", "xxxxx", 5]]), null);
  assert.equal(tooLong([["A", "x", 5], ["Your name", "xxxxxx", 5]]), "Your name is too long. Please keep it to 5 characters.");
});

test("newsletter: 5 an hour, and nothing is saved or sent past that", async () => {
  const { env, rows, mails } = setup();
  for (let i = 0; i < 5; i++) assert.equal((await call(subscribe, post("subscribe", { name: "A", email: `a${i}@example.com` }), env)).status, 200);
  const res = await call(subscribe, post("subscribe", { name: "A", email: "z@example.com" }), env);
  assert.equal(res.status, 429);
  assert.match(((await res.json()) as { error: string }).error, /Try again in an hour/);
  assert.equal(rows("subscribers"), 5);
  assert.equal(mails.length, 5);
  assert.equal((await call(subscribe, post("subscribe", { name: "A", email: "z@example.com" }, "203.0.113.2"), env)).status, 200);
});

test("newsletter: long, missing or odd input is refused without using a try", async () => {
  const { env, rows } = setup();
  for (const body of [{ name: "x".repeat(101), email: "a@example.com" }, { name: "A", email: `${"a".repeat(250)}@example.com` }, { name: 5, email: {} }, "not json", "[]", "null"]) {
    assert.equal((await call(subscribe, post("subscribe", body), env)).status, 400);
  }
  assert.equal(rows("subscribers"), 0);
  assert.equal(rows("rate_limits"), 0);
});

test("bottle: 5 an hour, signature capped", async () => {
  const { env, rows } = setup();
  const long = await call(bottle, post("bottle", { message: "a message in a bottle", author: "x".repeat(81) }), env);
  assert.equal(long.status, 400);
  for (let i = 0; i < 5; i++) assert.equal((await call(bottle, post("bottle", { message: "a message in a bottle", author: "Ned" }), env)).status, 200);
  assert.equal((await call(bottle, post("bottle", { message: "a message in a bottle" }), env)).status, 429);
  assert.equal(rows("bottles"), 5);
});

test("crew: 10 applications an hour across both kinds of form, every field capped", async () => {
  const { env, rows, mails } = setup();
  const ok = { name: "Ned", role: "first-mate" };
  for (const field of ["name", "role", "site_url", "bio", "twitter", "github", "linkedin", "discord", "instagram", "email"]) {
    const over = { ...ok, [field]: "x".repeat(501) };
    assert.equal((await call(crew, post("crew", over), env)).status, 400, field);
    assert.equal((await call(crew, form("crew", over), env)).status, 400, field);
  }
  assert.equal(rows("rate_limits"), 0);
  for (let i = 0; i < 10; i++) assert.equal((await call(crew, i % 2 ? post("crew", ok) : form("crew", ok), env)).status, 200);
  assert.equal((await call(crew, post("crew", ok), env)).status, 429);
  assert.equal((await call(crew, form("crew", { ...ok, photo: new Blob([PNG]) }), env)).status, 429);
  assert.equal(rows("crew"), 10);
  assert.equal(mails.length, 10);
});

test("crew: an ordinary application with a photo still goes through", async () => {
  const { env, raw, stored } = setup();
  const res = await call(crew, form("crew", { name: "Ned", role: "first-mate", bio: "a\r\nb", photo: new Blob([PNG]) }), env);
  assert.equal(res.status, 200);
  assert.equal(stored.size, 1);
  assert.deepEqual({ ...(raw.prepare("SELECT name, bio, site_url FROM crew").get() as object) }, { name: "Ned", bio: "a\nb", site_url: null });
});

test("admin sign-in: wrong tokens are limited, right ones never use a try up", async () => {
  const { env, rows } = setup();
  const ask = (token: string, ip = "203.0.113.1") =>
    call(admin, new Request("https://burkeruder.ai/api/admin?section=crew", { headers: { Authorization: `Bearer ${token}`, "CF-Connecting-IP": ip } }), env);
  for (let i = 0; i < 40; i++) assert.equal((await ask(TOKEN)).status, 200);
  for (let i = 0; i < 10; i++) assert.equal((await ask("wrong")).status, 401);
  assert.equal((await ask("wrong")).status, 429);
  assert.equal((await ask(TOKEN)).status, 429, "paused for this connection");
  assert.equal((await ask(TOKEN, "203.0.113.2")).status, 200, "other connections are unaffected");
  // The same count covers every endpoint that takes the token.
  assert.equal((await call(log, post("log", { day: 1, title: "t", body: "b" }, "203.0.113.1", { Authorization: "Bearer x" }), env)).status, 429);
  assert.equal((await call(bottle, new Request("https://burkeruder.ai/api/bottle?pending=1", { headers: { Authorization: "Bearer x", "CF-Connecting-IP": "203.0.113.1" } }), env)).status, 429);
  assert.equal(rows("log_entries"), 0);
});

test("admin sign-in: a request with no token isn't counted, and a broken counter lets nobody in", async () => {
  const { env, raw, rows } = setup();
  assert.equal((await call(admin, new Request("https://burkeruder.ai/api/admin"), env)).status, 401);
  assert.equal(rows("rate_limits"), 0);
  raw.exec("DROP TABLE rate_limits");
  const res = await call(admin, new Request("https://burkeruder.ai/api/admin", { headers: { Authorization: `Bearer ${TOKEN}` } }), env);
  assert.equal(res.status, 429);
});

test("uniform: the file is checked before a try or a paid slot is used", async () => {
  const { env, rows, spent } = setup();
  globalThis.fetch = (async () => { throw new Error("nothing should be called"); }) as typeof fetch;
  const bad: Array<[Record<string, string | Blob>, RegExp]> = [
    [{}, /No photo/],
    [{ photo: "just text" }, /No photo/],
    [{ photo: new Blob([]) }, /No photo/],
    [{ photo: new Blob(["<svg/>"], { type: "image/png" }) }, /JPG, PNG or WebP/],
    [{ photo: new Blob([PNG, new Uint8Array(5 * 1024 * 1024)]) }, /under 5MB/],
  ];
  for (const [fields, message] of bad) {
    const res = await call(uniform, form("uniform", fields), env);
    assert.equal(res.status, 400);
    assert.match(((await res.json()) as { error: string }).error, message);
  }
  const big = new Request("https://burkeruder.ai/api/uniform", { method: "POST", headers: { "Content-Length": "99999999" }, body: "x" });
  assert.equal((await call(uniform, big, env)).status, 400);
  assert.equal(spent(), 0);
  assert.equal(rows("rate_limits"), 0);
});

test("uniform and bio: a visitor sees a plain sentence when the upstream service fails", async () => {
  const { env, spent } = setup();
  globalThis.fetch = (async () => new Response("INTERNAL-DETAIL account 42", { status: 401 })) as typeof fetch;
  const quiet = console.error;
  console.error = () => {};
  try {
    for (const res of [
      await call(uniform, form("uniform", { photo: new Blob([PNG]) }), env),
      await call(transformBio, post("transform-bio", { bio: "hello" }), env),
    ]) {
      assert.equal(res.status, 502);
      const { error } = (await res.json()) as { error: string };
      assert.match(error, /^We couldn't .* try again later/);
      assert.ok(!error.includes("INTERNAL-DETAIL"));
    }
  } finally {
    console.error = quiet;
  }
  assert.equal(spent(), 4, "one day slot and one month slot each");
});

test("uniform: a good photo reaches the picture service under a name and type we chose", async () => {
  const { env, stored } = setup();
  const sent: Array<{ url: string; body: unknown; type?: string }> = [];
  globalThis.fetch = (async (input: string, init: { body?: unknown; headers?: Record<string, string> } = {}) => {
    sent.push({ url: input, body: init.body, type: init.headers?.["Content-Type"] });
    if (input.includes("initiate")) return Response.json({ upload_url: "https://up.example/1", file_url: "https://files.example/1" });
    if (input.includes("fal.run")) return Response.json({ images: [{ url: "https://v3.fal.media/files/a.png" }] });
    return new Response(input.includes("fal.media") ? PNG : "");
  }) as unknown as typeof fetch;
  const res = await call(uniform, form("uniform", { photo: new File([PNG], "holiday at home.html", { type: "text/html" }) }), env);
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(sent[0].body as string), { file_name: "photo.png", content_type: "image/png" });
  assert.equal(sent[1].type, "image/png");
  assert.equal(stored.size, 1);
});
