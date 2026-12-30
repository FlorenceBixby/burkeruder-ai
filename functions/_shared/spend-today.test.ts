import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { call, fakeD1 } from "./fake-d1.ts";
import { dayKey, monthKey } from "./spend.ts";
import { onRequest as admin } from "../api/admin.ts";

const SCHEMA = readFileSync(new URL("../../schema.sql", import.meta.url), "utf8");

test("the console is told today's paid calls against the limits, to a signed-in owner only", async () => {
  const { d1, raw } = fakeD1(SCHEMA);
  const now = new Date();
  const count = raw.prepare("INSERT INTO spend_counters (service, period, count) VALUES (?, ?, ?)");
  count.run("fal", dayKey(now), 32); // 80% of 40
  count.run("fal", monthKey(now), 32);
  count.run("anthropic", dayKey(now), 239); // just under 80% of 300
  count.run("ai", dayKey(now), 5);
  count.run("ai", monthKey(now), 20);
  const env = { DB: d1, ADMIN_TOKEN: "test-admin-token", CAP_AI_DAILY: "5" };
  const get = (token: string) =>
    call(admin, new Request("https://burkeruder.ai/api/admin?section=spend", { headers: { Authorization: `Bearer ${token}` } }), env);

  assert.equal((await get("wrong")).status, 401);
  assert.deepEqual(await (await get("test-admin-token")).json(), [
    { service: "fal", day: 32, dayCap: 40, dayLevel: "warn", month: 32, monthCap: 400, monthLevel: null },
    { service: "anthropic", day: 239, dayCap: 300, dayLevel: null, month: 0, monthCap: 3000, monthLevel: null },
    { service: "ai", day: 5, dayCap: 5, dayLevel: "full", month: 20, monthCap: 1000, monthLevel: null },
  ]);
});
