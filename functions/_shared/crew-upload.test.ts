import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fakeD1 } from "./fake-d1.ts";
import { checkRateLimit } from "./rate-limit.ts";

test("per-IP limit allows 5 an hour, per address", async () => {
  const { d1 } = fakeD1("CREATE TABLE rate_limits (ip TEXT, endpoint TEXT, count INTEGER, window_start INTEGER, PRIMARY KEY (ip, endpoint));");
  for (let i = 0; i < 5; i++) assert.equal(await checkRateLimit(d1, "a", "crew-photo", 5), true);
  assert.equal(await checkRateLimit(d1, "a", "crew-photo", 5), false);
  assert.equal(await checkRateLimit(d1, "b", "crew-photo", 5), true);
});

test("crew.ts validates text and rate limits before spending a photo check", () => {
  const src = readFileSync(new URL("../api/crew.ts", import.meta.url), "utf8");
  const at = (s: string) => { const i = src.indexOf(s); assert.ok(i > -1, s); return i; };
  assert.ok(at("const earlyInvalid = textProblem(") < at('reserveSpend(env.DB, "ai"'));
  assert.ok(at('"crew-photo"') < at('reserveSpend(env.DB, "ai"'));
});
