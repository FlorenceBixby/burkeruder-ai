import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { call, fakeD1 } from "./fake-d1.ts";
import { onRequestPost as transformBio } from "../api/transform-bio.ts";
import { onRequest as crew } from "../api/crew.ts";
import { onRequest as admin } from "../api/admin.ts";

const SCHEMA = readFileSync(new URL("../../schema.sql", import.meta.url), "utf8");
const PNG = new Uint8Array(readFileSync(new URL("../../public/avatar.png", import.meta.url)));

type Row = { tool: string; good: number | null; unclear: number | null; failed: number | null };

function setup() {
  const { d1, raw } = fakeD1(SCHEMA);
  let answer: unknown = { answer: "no" };
  const env = {
    DB: d1,
    ADMIN_TOKEN: "test-token",
    ANTHROPIC_API_KEY: "test-key",
    AI: { run: async () => { if (answer instanceof Error) throw answer; return answer; } },
    PHOTOS: { put: async () => {}, head: async () => null },
    MAILER: { fetch: async () => new Response("{}") },
  };
  const health = async () => {
    const res = await call(admin, new Request("https://burkeruder.ai/api/admin?section=models", { headers: { Authorization: "Bearer test-token" } }), env);
    assert.equal(res.status, 200);
    const rows = (await res.json()) as Row[];
    return Object.fromEntries(rows.map((r) => [r.tool, r]));
  };
  const spentRows = () => raw.prepare("SELECT service FROM spend_counters ORDER BY service").all().map((r) => (r as { service: string }).service);
  return { env, health, spentRows, setAnswer: (a: unknown) => { answer = a; } };
}

const bio = () => new Request("https://burkeruder.ai/api/transform-bio", { method: "POST", body: JSON.stringify({ bio: "hello" }) });
const application = () => {
  const fd = new FormData();
  fd.append("name", "Ned");
  fd.append("role", "Intern");
  fd.append("photo", new Blob([PNG]));
  return new Request("https://burkeruder.ai/api/crew", { method: "POST", body: fd });
};

async function quietly<T>(run: () => Promise<T>): Promise<T> {
  const was = console.error;
  console.error = () => {};
  try { return await run(); } finally { console.error = was; }
}

test("admin shows when the bio model last answered and last failed", async (t) => {
  const { env, health, spentRows } = setup();
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 1) });
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });

  assert.deepEqual((await health()).bio, { tool: "bio", good: null, unclear: null, failed: null });

  globalThis.fetch = (async () => Response.json({ content: [{ text: "A man, precisely." }] })) as typeof fetch;
  assert.equal((await call(transformBio, bio(), env)).status, 200);
  const first = Date.now();
  assert.deepEqual((await health()).bio, { tool: "bio", good: first, unclear: null, failed: null });

  for (const upstream of [
    async () => new Response("{}", { status: 404 }),
    async () => { throw new TypeError("no connection"); },
    async () => new Response("not json"),
    async () => Response.json({ type: "error" }),
  ]) {
    t.mock.timers.tick(60_000);
    globalThis.fetch = upstream as typeof fetch;
    assert.equal((await quietly(() => call(transformBio, bio(), env))).status, 502);
    assert.deepEqual((await health()).bio, { tool: "bio", good: first, unclear: null, failed: Date.now() });
  }
  const failed = Date.now();

  // It answered, with nothing usable: that is not the same as not answering.
  for (const content of [[], [{ text: "  " }]]) {
    t.mock.timers.tick(60_000);
    globalThis.fetch = (async () => Response.json({ content })) as typeof fetch;
    assert.equal((await quietly(() => call(transformBio, bio(), env))).status, 502);
    assert.deepEqual((await health()).bio, { tool: "bio", good: first, unclear: Date.now(), failed });
  }
  assert.deepEqual(spentRows(), ["anthropic", "anthropic"], "the notes stay out of the spending counts");
});

test("admin shows when the photo check last answered, answered unclearly and failed", async (t) => {
  const { env, health, setAnswer } = setup();
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 1) });
  const check = async () => {
    assert.equal((await quietly(() => call(crew, application(), env))).status, 200, "the application still goes through");
    return (await health())["photo-check"];
  };

  const first = Date.now();
  assert.deepEqual(await check(), { tool: "photo-check", good: first, unclear: null, failed: null });

  let unclear = null;
  for (const answer of [{ answer: "it is hard to say" }, { result: { answer: "" } }]) {
    t.mock.timers.tick(3_601_000); // past the hourly limit on photos
    setAnswer(answer);
    unclear = Date.now();
    assert.deepEqual(await check(), { tool: "photo-check", good: first, unclear, failed: null });
  }

  for (const answer of [new Error("no such model"), { error: "no such model" }, null]) {
    t.mock.timers.tick(3_601_000); // past the hourly limit on photos
    setAnswer(answer);
    assert.deepEqual(await check(), { tool: "photo-check", good: first, unclear, failed: Date.now() });
  }
});
