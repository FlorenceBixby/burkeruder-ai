import { agents, type Agent } from "../../src/lib/agents";

interface Env {
  CF_API_TOKEN: string;
  CF_ACCOUNT_ID: string;
}

type Status = "deployed" | "unknown";

interface StatusEntry {
  status: Status;
  lastRun: string | null;
}

const CACHE_SECONDS = 300;

async function fetchWorkerDeployStatus(
  script: string,
  accountId: string,
  token: string
): Promise<StatusEntry> {
  const res = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/services/${script}`,
    { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) }
  );
  if (!res.ok) return { status: "unknown", lastRun: null };

  const data: { result?: { modified_on?: string } } = await res.json();
  const modifiedOn = data.result?.modified_on ?? null;
  return { status: modifiedOn ? "deployed" : "unknown", lastRun: modifiedOn };
}

async function resolveStatus(agent: Agent, env: Env): Promise<StatusEntry> {
  try {
    return await fetchWorkerDeployStatus(agent.worker, env.CF_ACCOUNT_ID, env.CF_API_TOKEN);
  } catch {
    return { status: "unknown", lastRun: null };
  }
}

export const onRequestGet: PagesFunction<Env> = async (context) => {
  const cache = (caches as unknown as { default: Cache }).default;
  const cacheKey = new Request(context.request.url, context.request);
  const cached = await cache.match(cacheKey);
  if (cached) return cached;

  const entries = await Promise.all(
    agents.map(async (agent) => [agent.id, await resolveStatus(agent, context.env)] as const)
  );
  const result = Object.fromEntries(entries);

  const response = new Response(JSON.stringify(result), {
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": `public, max-age=${CACHE_SECONDS}`,
      "Access-Control-Allow-Origin": "*",
    },
  });

  context.waitUntil(cache.put(cacheKey, response.clone()));
  return response;
};
