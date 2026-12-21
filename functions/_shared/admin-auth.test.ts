import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { isAdminRequest } from "./admin-auth.ts";

const TOKEN = "test-admin-token-value";
const req = (headers: Record<string, string> = {}, url = "https://burkeruder.ai/api/admin") => new Request(url, { headers });

test("accepts only the exact token in a Bearer header", async () => {
  assert.equal(await isAdminRequest(req({ Authorization: `Bearer ${TOKEN}` }), TOKEN), true);
  for (const h of [`Bearer ${TOKEN}x`, `Bearer ${TOKEN.slice(0, -1)}`, TOKEN, `Basic ${TOKEN}`, "Bearer ", ""]) {
    assert.equal(await isAdminRequest(req(h ? { Authorization: h } : {}), TOKEN), false, h);
  }
});

test("a token in the query string is ignored", async () => {
  assert.equal(await isAdminRequest(req({}, `https://burkeruder.ai/api/admin?token=${TOKEN}`), TOKEN), false);
});

test("fails closed when the secret is unset", async () => {
  assert.equal(await isAdminRequest(req({ Authorization: "Bearer undefined" }), undefined), false);
  assert.equal(await isAdminRequest(req({ Authorization: "Bearer " }), ""), false);
});

test("no function or page reads an admin token from the URL or compares it by hand", () => {
  const dir = new URL("../api/", import.meta.url);
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".ts"))) {
    const src = readFileSync(new URL(f, dir), "utf8");
    assert.ok(!/[=!]==?\s*env\.ADMIN_TOKEN|searchParams\.get\("token"\).*ADMIN/.test(src), f);
  }
  assert.ok(!readFileSync(new URL("../api/admin.ts", import.meta.url), "utf8").includes('get("token")'));
  assert.ok(!readFileSync(new URL("../../src/app/admin/page.tsx", import.meta.url), "utf8").includes("token="));
});
