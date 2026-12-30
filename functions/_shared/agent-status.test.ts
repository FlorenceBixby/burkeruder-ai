import { test } from "node:test";
import assert from "node:assert/strict";
import { onRequestGet } from "../api/agent-status.ts";
import { agents } from "../../src/lib/agents.ts";

test("agent status: an agent that is off duty never reads as running, whatever GitHub or Cloudflare say", async t => {
  const g = globalThis as Record<string, unknown>;
  const before = { caches: g.caches, fetch: g.fetch };
  t.after(() => Object.assign(g, before));
  g.caches = { default: { match: async () => undefined, put: async () => {} } };
  g.fetch = async () => Response.json({
    workflow_runs: [{ conclusion: "success", updated_at: "2026-01-01T00:00:00Z" }],
    result: { modified_on: "2026-01-01T00:00:00Z" },
  });
  const request = new Request("https://example.test/api/agent-status");
  const context = { request, env: {}, waitUntil: () => {} } as unknown as Parameters<typeof onRequestGet>[0];
  const body = await (await onRequestGet(context)).json() as Record<string, { status: string; lastRun: string | null }>;

  const offDuty = agents.filter(a => a.offDuty);
  assert.ok(offDuty.length);
  for (const a of offDuty) assert.deepEqual(body[a.id], { status: a.offDuty, lastRun: null }, a.id);
});
