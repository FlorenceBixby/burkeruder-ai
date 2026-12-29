import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { call, fakeD1 } from "./fake-d1.ts";
import { DEFAULT_CAPS } from "./spend.ts";
import { onRequestPost as uniform } from "../api/uniform.ts";

const SCHEMA = readFileSync(new URL("../../schema.sql", import.meta.url), "utf8");
const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
const HOUR = 3_600_000;

test("one visitor gets a small share of the day's uniform photos, whatever the hour", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2027-01-10T01:00:00Z") });
  t.mock.method(console, "error", () => {});
  // The picture service is away, which is after a try has been used.
  t.mock.method(globalThis, "fetch", async () => new Response("", { status: 500 }));
  const { d1 } = fakeD1(SCHEMA);
  const env = { DB: d1, FAL_KEY: "test" } as Record<string, unknown>;
  const ask = async (ip = "1.1.1.1") => {
    const form = new FormData();
    form.set("photo", new Blob([PNG]));
    return call(uniform, new Request("https://burkeruder.ai/api/uniform", { method: "POST", headers: { "CF-Connecting-IP": ip }, body: form }), env);
  };
  let tries = 0;
  while ((await ask()).status === 502) tries++;
  assert.ok(tries >= 2 && tries * 10 <= DEFAULT_CAPS.fal.daily, `${tries} of ${DEFAULT_CAPS.fal.daily}`);

  t.mock.timers.tick(5 * HOUR);
  const refused = await ask();
  assert.equal(refused.status, 429);
  assert.match(((await refused.json()) as { error: string }).error, /tomorrow/);
  assert.equal((await ask("2.2.2.2")).status, 502, "someone else still can");

  t.mock.timers.tick(20 * HOUR);
  assert.equal((await ask()).status, 502, "a day later");
});

test("a visitor turned away because the day is full keeps their try", async () => {
  const { d1, raw } = fakeD1(SCHEMA);
  const env = { DB: d1, FAL_KEY: "test" };
  const today = new Date().toISOString().slice(0, 10);
  raw.exec(`INSERT INTO spend_counters (service, period, count) VALUES ('fal', 'd:${today}', ${DEFAULT_CAPS.fal.daily})`);
  const form = new FormData();
  form.set("photo", new Blob([PNG]));
  assert.equal((await call(uniform, new Request("https://burkeruder.ai/api/uniform", { method: "POST", body: form }), env)).status, 503);
  assert.equal((raw.prepare("SELECT count FROM rate_limits WHERE endpoint = 'uniform'").get() as { count: number }).count, 0);
});

test("files that can't be read are counted too, without using up a uniform photo", async () => {
  const { d1, raw } = fakeD1(SCHEMA);
  const env = { DB: d1, FAL_KEY: "test" };
  const ask = async () => {
    const form = new FormData();
    form.set("photo", new Blob([PNG.subarray(0, 20)]));
    return (await call(uniform, new Request("https://burkeruder.ai/api/uniform", { method: "POST", body: form }), env)).status;
  };
  const answers = [];
  for (let i = 0; i < 25; i++) answers.push(await ask());
  assert.deepEqual(answers, [...Array(20).fill(400), ...Array(5).fill(429)]);
  assert.equal(raw.prepare("SELECT count FROM rate_limits WHERE endpoint = 'uniform'").get(), undefined);
  assert.equal(raw.prepare("SELECT count FROM spend_counters").get(), undefined);
});
