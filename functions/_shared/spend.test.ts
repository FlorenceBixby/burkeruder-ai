import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fakeD1 } from "./fake-d1.ts";
import { reserveSpend, capsFor, evaluateSpend, DEFAULT_CAPS, dayKey, monthKey } from "./spend.ts";

const SCHEMA = `CREATE TABLE spend_counters (service TEXT NOT NULL, period TEXT NOT NULL, count INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (service, period));`;
const T = new Date("2026-12-19T15:00:00Z");
const count = (raw: ReturnType<typeof fakeD1>["raw"], service: string, period: string) =>
  (raw.prepare("SELECT count FROM spend_counters WHERE service=? AND period=?").get(service, period) as { count: number } | undefined)?.count ?? 0;

test("reserves until the daily cap, then refuses without incrementing further", async () => {
  const { d1, raw } = fakeD1(SCHEMA);
  const env = { CAP_FAL_DAILY: 3, CAP_FAL_MONTHLY: 100 };
  for (let i = 0; i < 3; i++) assert.deepEqual(await reserveSpend(d1, "fal", env, T), { ok: true });
  assert.deepEqual(await reserveSpend(d1, "fal", env, T), { ok: false, reason: "daily" });
  assert.deepEqual(await reserveSpend(d1, "fal", env, T), { ok: false, reason: "daily" });
  assert.equal(count(raw, "fal", dayKey(T)), 3);
  assert.equal(count(raw, "fal", monthKey(T)), 3);
});

test("monthly cap holds across days and releases the day slot it just took", async () => {
  const { d1, raw } = fakeD1(SCHEMA);
  const env = { CAP_ANTHROPIC_DAILY: 10, CAP_ANTHROPIC_MONTHLY: 4 };
  const d1st = new Date("2026-12-01T10:00:00Z"), d2nd = new Date("2026-12-02T10:00:00Z");
  for (const d of [d1st, d1st, d2nd, d2nd]) assert.equal((await reserveSpend(d1, "anthropic", env, d)).ok, true);
  const res = await reserveSpend(d1, "anthropic", env, new Date("2026-12-03T10:00:00Z"));
  assert.deepEqual(res, { ok: false, reason: "monthly" });
  assert.equal(count(raw, "anthropic", "d:2026-12-03"), 0, "day slot was given back");
  assert.equal((await reserveSpend(d1, "anthropic", env, new Date("2027-01-01T00:00:01Z"))).ok, true, "new month starts fresh");
});

test("services are capped independently", async () => {
  const { d1 } = fakeD1(SCHEMA);
  const env = { CAP_FAL_DAILY: 1, CAP_FAL_MONTHLY: 1 };
  assert.equal((await reserveSpend(d1, "fal", env, T)).ok, true);
  assert.equal((await reserveSpend(d1, "fal", env, T)).ok, false);
  assert.equal((await reserveSpend(d1, "anthropic", env, T)).ok, true);
});

test("concurrent reservations can never exceed the cap", async () => {
  const { d1, raw } = fakeD1(SCHEMA);
  const env = { CAP_FAL_DAILY: 5, CAP_FAL_MONTHLY: 5 };
  const results = await Promise.all(Array.from({ length: 40 }, () => reserveSpend(d1, "fal", env, T)));
  assert.equal(results.filter((r) => r.ok).length, 5);
  assert.equal(count(raw, "fal", dayKey(T)), 5);
});

test("fails CLOSED when the counter database errors", async () => {
  const broken = { prepare: () => { throw new Error("db down"); } } as unknown as D1Database;
  assert.deepEqual(await reserveSpend(broken, "fal", {}, T), { ok: false, reason: "error" });
  const { d1 } = fakeD1("CREATE TABLE unrelated (x INTEGER);"); // table missing
  assert.deepEqual(await reserveSpend(d1, "anthropic", {}, T), { ok: false, reason: "error" });
});

test("caps: defaults, valid overrides, junk overrides ignored", () => {
  assert.deepEqual(capsFor("fal"), DEFAULT_CAPS.fal);
  assert.deepEqual(capsFor("fal", { CAP_FAL_DAILY: "7", CAP_FAL_MONTHLY: 70 }), { daily: 7, monthly: 70 });
  assert.deepEqual(capsFor("fal", { CAP_FAL_DAILY: "abc", CAP_FAL_MONTHLY: -5 }), DEFAULT_CAPS.fal);
  assert.deepEqual(capsFor("fal", { CAP_FAL_DAILY: 0 }), DEFAULT_CAPS.fal, "zero is not a way to disable the cap");
  assert.deepEqual(capsFor("fal", { CAP_FAL_DAILY: "1e300", CAP_FAL_MONTHLY: 4001 }), DEFAULT_CAPS.fal, "absurd overrides ignored");
  assert.deepEqual(capsFor("fal", { CAP_FAL_DAILY: 400 }), { daily: 400, monthly: 400 }, "10x default allowed");
});

test("evaluateSpend flags 80% as warn and 100% as full, nothing below", () => {
  const env = { CAP_FAL_DAILY: 10, CAP_FAL_MONTHLY: 100, CAP_ANTHROPIC_DAILY: 10, CAP_ANTHROPIC_MONTHLY: 100 };
  const rows = [
    { service: "fal" as const, period: dayKey(T), count: 8 },
    { service: "fal" as const, period: monthKey(T), count: 79 },
    { service: "anthropic" as const, period: dayKey(T), count: 10 },
    { service: "anthropic" as const, period: "d:2026-12-18", count: 10 }, // yesterday: ignored
  ];
  assert.deepEqual(evaluateSpend(rows, env, T), [
    { service: "fal", window: "day", used: 8, cap: 10, level: "warn" },
    { service: "anthropic", window: "day", used: 10, cap: 10, level: "full" },
  ]);
  assert.deepEqual(evaluateSpend([], env, T), []);
});

test("both paid endpoints reserve BEFORE calling out", () => {
  for (const [file, upstream] of [["uniform.ts", "rest.alpha.fal.ai"], ["transform-bio.ts", "api.anthropic.com"]]) {
    const src = readFileSync(new URL(`../api/${file}`, import.meta.url), "utf8");
    const r = src.indexOf("reserveSpend(");
    const u = src.indexOf(upstream);
    assert.ok(r > -1 && u > -1 && r < u, `${file}: reserveSpend must come before the ${upstream} call`);
  }
});

test("Workers AI is capped and reserved before the model runs", async () => {
  const { d1 } = fakeD1(SCHEMA);
  const env = { CAP_AI_DAILY: 1, CAP_AI_MONTHLY: 5 };
  assert.equal((await reserveSpend(d1, "ai", env, T)).ok, true);
  assert.equal((await reserveSpend(d1, "ai", env, T)).ok, false);
  assert.equal(evaluateSpend([{ service: "ai", period: dayKey(T), count: 1 }], env, T)[0].level, "full");
  const src = readFileSync(new URL("../api/crew.ts", import.meta.url), "utf8");
  const reserve = src.indexOf('reserveSpend(env.DB, "ai"');
  assert.ok(reserve > -1 && reserve < src.indexOf("await checkPhoto("));
});
