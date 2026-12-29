import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { call, fakeD1 } from "./fake-d1.ts";
import { PUBLIC_CREW_SELECT } from "./crew-public.ts";
import { onRequest as crew } from "../api/crew.ts";
import { onRequest as count } from "../api/count.ts";
import { onRequest as admin } from "../api/admin.ts";

const FUNCTIONS = new URL("../", import.meta.url);
const SCHEMA = readFileSync(new URL("../schema.sql", FUNCTIONS), "utf8");

// Every live table and its columns, in order. A change to the live database belongs here
// and in schema.sql together. (The live database was read on 2026-12-29.)
const LIVE: Record<string, string[]> = {
  crew: ["id", "name", "role", "site_url", "photo_key", "bio", "approved", "created_at", "twitter", "github", "linkedin", "discord", "instagram", "email", "position"],
  subscribers: ["id", "name", "email", "confirmed", "confirm_token", "created_at"],
  log_entries: ["id", "day", "title", "body", "published", "created_at"],
  bottles: ["id", "message", "author", "approved", "created_at"],
  rate_limits: ["ip", "endpoint", "count", "window_start"],
  action_tokens: ["token", "crew_id", "action", "used", "created_at"],
  reunion_rsvps: ["id", "name_key", "name", "household", "party_size", "picks", "note", "created_at", "updated_at", "attendees"],
  spend_counters: ["service", "period", "count"],
};

test("schema.sql builds every live table with the live columns, in the live order", () => {
  const { raw } = fakeD1(SCHEMA);
  for (const [table, columns] of Object.entries(LIVE)) {
    const got = raw.prepare(`PRAGMA table_info(${table})`).all().map((c) => (c as { name: string }).name);
    assert.deepEqual(got, columns, table);
  }
});

test("schema.sql can be run again without harm", () => {
  const { raw } = fakeD1(SCHEMA);
  raw.exec("INSERT INTO bottles (id, message) VALUES ('a', 'hello')");
  raw.exec(SCHEMA);
  assert.equal((raw.prepare("SELECT COUNT(*) AS n FROM bottles").get() as { n: number }).n, 1);
});

test("every fixed query in the API is valid against schema.sql", () => {
  const { raw } = fakeD1(SCHEMA);
  let checked = 0;
  for (const name of readdirSync(FUNCTIONS, { recursive: true, encoding: "utf8" })) {
    if (!name.endsWith(".ts") || name.endsWith(".test.ts") || name.endsWith("fake-d1.ts")) continue;
    const src = readFileSync(new URL(name.split("/").map(encodeURIComponent).join("/"), FUNCTIONS), "utf8");
    for (const m of src.matchAll(/\.prepare\(\s*(?:"([^"\n]+)"|`([^`]+)`)/g)) {
      const sql = (m[1] ?? m[2]).replace("${PUBLIC_CREW_SELECT}", PUBLIC_CREW_SELECT);
      // Queries put together at run time are covered by the tests that call the endpoints.
      if (sql.includes("${")) continue;
      assert.doesNotThrow(() => raw.prepare(sql), `${name}: ${sql}`);
      checked++;
    }
  }
  assert.ok(checked >= 30, `found ${checked} queries`);
});

test("crew: apply, review, approve and list work end to end on schema.sql", async () => {
  const { d1 } = fakeD1(SCHEMA);
  const mails: Array<{ subject: string }> = [];
  const env = {
    DB: d1, ADMIN_TOKEN: "test-admin-token",
    MAILER: { fetch: async (_url: string, init: { body: string }) => { mails.push(JSON.parse(init.body)); return new Response("{}"); } },
  };
  const url = "https://burkeruder.ai/api";
  const applicant = {
    name: "Ned", role: "first-mate", site_url: "https://example.com", bio: "Hello", twitter: "@t", github: "g",
    linkedin: "l", discord: "d", instagram: "@i", email: "ned@example.com",
  };
  const applied = await call(crew, new Request(`${url}/crew`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(applicant) }), env);
  assert.equal(applied.status, 200);
  const { id } = (await applied.json()) as { id: string };
  assert.equal(mails.length, 1);

  const asAdmin = { Authorization: "Bearer test-admin-token" };
  const section = async (name: string) =>
    (await (await call(admin, new Request(`${url}/admin?section=${name}`, { headers: asAdmin }), env)).json()) as Array<Record<string, unknown>>;
  for (const name of ["crew", "approved-crew", "bottles", "subscribers", "log"]) assert.ok(Array.isArray(await section(name)), name);
  assert.equal((await section("crew"))[0].email, "ned@example.com");

  const counted = async () => ((await (await call(count, new Request(`${url}/count`), env)).json()) as { count: number }).count;
  assert.equal(await counted(), 0);
  const approved = await call(admin, new Request(`${url}/admin?section=crew`, { method: "POST", headers: asAdmin, body: JSON.stringify({ id, action: "approve" }) }), env);
  assert.equal(((await approved.json()) as { position: number }).position, 1);
  assert.equal(await counted(), 1);
  assert.equal((await section("approved-crew"))[0].position, 1);

  const [card] = (await (await call(crew, new Request(`${url}/crew`), env)).json()) as Array<Record<string, unknown>>;
  assert.equal(card.name, "Ned");
  assert.equal(card.linkedin, "l");
  assert.ok(!("email" in card));
});
