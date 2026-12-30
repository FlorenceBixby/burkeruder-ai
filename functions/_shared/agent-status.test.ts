import { test } from "node:test";
import assert from "node:assert/strict";
import { onRequestGet } from "../api/agent-status.ts";

test("agent status: only the crew on the page, each with its Worker's deploy or unknown", async t => {
  const g = globalThis as Record<string, unknown>;
  const before = { caches: g.caches, fetch: g.fetch };
  t.after(() => Object.assign(g, before));
  g.caches = { default: { match: async () => undefined, put: async () => {} } };
  g.fetch = async (url: string) => url.endsWith("/personal-cron")
    ? new Response("no", { status: 403 })
    : Response.json({ result: { modified_on: "2026-01-01T00:00:00Z" } });
  const request = new Request("https://example.test/api/agent-status");
  const context = { request, env: {}, waitUntil: () => {} } as unknown as Parameters<typeof onRequestGet>[0];

  const deployed = { status: "deployed", lastRun: "2026-01-01T00:00:00Z" };
  assert.deepEqual(await (await onRequestGet(context)).json(), {
    "chief-of-staff": deployed,
    "hull-inspector": deployed,
    "sailing-master": { status: "unknown", lastRun: null },
  });
});

test("agent status: a lookup that hangs is given up after 5 seconds, and only that agent reads unknown", { timeout: 2000 }, async t => {
  const g = globalThis as Record<string, unknown>;
  const before = { caches: g.caches, fetch: g.fetch };
  t.after(() => Object.assign(g, before));
  g.caches = { default: { match: async () => undefined, put: async () => {} } };
  const limits: number[] = [];
  t.mock.method(AbortSignal, "timeout", (ms: number) => {
    limits.push(ms);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 10); // the 5 seconds, played fast
    return controller.signal;
  });
  g.fetch = (url: string, init?: RequestInit) => url.endsWith("/security-agent")
    ? new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)))
    : Promise.resolve(Response.json({ result: { modified_on: "2026-01-01T00:00:00Z" } }));
  const request = new Request("https://example.test/api/agent-status");
  const context = { request, env: {}, waitUntil: () => {} } as unknown as Parameters<typeof onRequestGet>[0];

  const deployed = { status: "deployed", lastRun: "2026-01-01T00:00:00Z" };
  assert.deepEqual(await (await onRequestGet(context)).json(), {
    "chief-of-staff": deployed,
    "hull-inspector": { status: "unknown", lastRun: null },
    "sailing-master": deployed,
  });
  assert.deepEqual(limits, [5000, 5000, 5000]);
});
