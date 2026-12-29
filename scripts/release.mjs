// Release steps for .github/workflows/ci.yml. Each command is one CI step:
//
//   node scripts/release.mjs built-check        the built pages in out/ carry DEPLOY_SHA and their headings
//   node scripts/release.mjs site-live          print the id of the live deployment
//   node scripts/release.mjs site-check         wait for DEPLOY_SHA to be live, then read the main pages
//   node scripts/release.mjs site-put-back      return to PREVIOUS_ID if something newer is live
//   node scripts/release.mjs reunion-needed     print "needed=true" if the live reunion page isn't DEPLOY_SHA
//   node scripts/release.mjs reunion-live       print the live version id of the reunion Worker
//   node scripts/release.mjs reunion-check      wait for DEPLOY_SHA to be live on the reunion page
//   node scripts/release.mjs reunion-put-back   return the reunion Worker to PREVIOUS_ID
//
// Only the "live" and "put-back" commands use the Cloudflare key.

import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const SITE = "https://burkeruder.ai";
export const REUNION = "https://reunion.burkeruder.ai/";
const PROJECT = "burkeruder-ai";
const WORKER = "reunion-gazette";

// The main pages, and words from each one's heading.
export const PAGES = [
  ["/", "Burke Ruder"],
  ["/crew/", "Team Zissou"],
  ["/join/", "Join Team Zissou"],
  ["/photos/", "Field Notes"],
  ["/photos/downtown-austin/", "Downtown Austin"],
  ["/projects/", "Projects"],
  ["/updates/", "Sign Up for Updates"],
  ["/bottle/", "Message in a Bottle"],
];

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** What the checks need from the outside; tests pass their own. */
const outside = {
  fetch: (url, init = {}) => fetch(url, { signal: AbortSignal.timeout(15_000), ...init }),
  wait,
  now: () => Date.now(),
};

// Goes round the checks until all pass, one gives `tries` wrong answers, or time is up.
// A check that throws NotYet saw the previous version: ask again, but hold nothing against
// the release until time is up.
class NotYet extends Error {}

export async function untilGood(checks, { tries = 7, pauseMs = 10_000, limitMs = 360_000, io = outside } = {}) {
  const started = io.now();
  let open = checks.map(([label, run]) => ({ label, run, wrong: 0, problem: "" }));
  for (;;) {
    const left = [];
    for (const c of open) {
      try {
        await c.run();
        console.log(`ok: ${c.label}`);
      } catch (e) {
        if (!(e instanceof NotYet)) c.wrong++;
        c.problem = e.message;
        console.log(`not yet: ${c.label}: ${c.problem}`);
        left.push(c);
      }
    }
    open = left;
    if (!open.length) return [];
    if (open.some((c) => c.wrong >= tries) || io.now() - started + pauseMs > limitMs) {
      return open.map((c) => `${c.label}: ${c.problem}`);
    }
    await io.wait(pauseMs);
  }
}

const stampOn = (html) => /<meta name="x-deploy-sha" content="([^"]*)"/.exec(html)?.[1];

function checkPage(html, sha, words) {
  const stamp = stampOn(html);
  if (stamp !== sha) throw new NotYet(`shows version ${stamp ?? "without a stamp"}`);
  const heading = (/<h1[^>]*>([\s\S]*?)<\/h1>/.exec(html)?.[1] ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
  if (!heading.includes(words)) throw new Error(`the heading doesn't say "${words}"`);
}

export function builtProblems(sha, read) {
  return PAGES.flatMap(([path, words]) => {
    try { checkPage(read(path), sha, words); return []; } catch (e) { return [`${path}: ${e.message}`]; }
  });
}

export function siteChecks(sha, io = outside) {
  const page = async (path, words) => {
    const res = await io.fetch(SITE + path);
    if (res.status !== 200) throw new Error(`answered ${res.status}`);
    checkPage(await res.text(), sha, words);
  };
  return [
    ...PAGES.map(([path, words]) => [path, () => page(path, words)]),
    // The API doesn't say which version answered, so it has to be right several times in a row.
    ["/api/count", async () => {
      for (let i = 0; i < 5; i++) {
        if (i) await io.wait(1000);
        const res = await io.fetch(`${SITE}/api/count`);
        if (res.status !== 200) throw new Error(`answered ${res.status}`);
        const { count } = await res.json();
        if (!Number.isInteger(count)) throw new Error("didn't give a whole number");
      }
    }],
  ];
}

async function reunionStamp(io) {
  const res = await io.fetch(REUNION);
  const html = await res.text();
  if (res.status !== 200) throw new Error(`answered ${res.status}`);
  if (!html.includes("The Reunion Gazette")) throw new Error("isn't the reunion page");
  return res.headers.get("x-deploy-sha");
}

// True when the live reunion page wasn't made from the last commit that changed it. Asking
// the page itself means a missed or failed release is caught up by the next one.
export async function reunionNeeded(sha, io = outside) {
  for (let i = 0; ; i++) {
    try {
      return (await reunionStamp(io)) !== sha;
    } catch (e) {
      if (i === 2) throw e;
      await io.wait(5000);
    }
  }
}

export function reunionChecks(sha, io = outside) {
  return [["reunion page", async () => {
    for (let i = 0; i < 3; i++) {
      if (i) await io.wait(1000);
      const stamp = await reunionStamp(io);
      if (stamp !== sha) throw new NotYet(`shows version ${stamp ?? "without a stamp"}`);
    }
  }]];
}

// ── Cloudflare ─────────────────────────────────────────────────────────────

export function cloudflare(env = process.env, io = outside) {
  const base = `https://api.cloudflare.com/client/v4/accounts/${env.CLOUDFLARE_ACCOUNT_ID}`;
  return async (path, body) => {
    const res = await io.fetch(base + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${env.CLOUDFLARE_API_TOKEN}`, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data = await res.json();
    // Only codes and messages: a project's answer also carries its settings.
    if (!data.success) throw new Error(`Cloudflare refused: ${(data.errors ?? []).map((e) => `${e.code} ${e.message}`).join("; ")}`);
    return data.result;
  };
}

export const site = {
  name: "site",
  async live(cf) {
    const id = (await cf(`/pages/projects/${PROJECT}`))?.canonical_deployment?.id;
    if (!id) throw new Error("couldn't tell which deployment is live");
    return id;
  },
  putBack: (cf, id) => cf(`/pages/projects/${PROJECT}/deployments/${id}/rollback`, {}),
};

export const reunion = {
  name: "reunion page",
  async live(cf) {
    // The newest deployment is what is live.
    const all = (await cf(`/workers/scripts/${WORKER}/deployments`))?.deployments ?? [];
    const versions = all.toSorted((a, b) => (a.created_on < b.created_on ? 1 : -1))[0]?.versions;
    if (versions?.length !== 1) throw new Error("couldn't tell which version is live");
    return versions[0].version_id;
  },
  putBack: (cf, id) => cf(`/workers/scripts/${WORKER}/deployments`, {
    strategy: "percentage",
    versions: [{ version_id: id, percentage: 100 }],
    annotations: { "workers/message": "Put back after a failed release" },
  }),
};

// Returns what was live before the release, and proves it by asking Cloudflare again.
export async function putBack(target, previousId, cf, io = outside) {
  if (!previousId) throw new Error("the previous version wasn't recorded");
  if ((await target.live(cf)) === previousId) return "The release never went live; nothing to put back.";
  await target.putBack(cf, previousId);
  for (let i = 0; i < 12; i++) {
    await io.wait(5000);
    if ((await target.live(cf).catch(() => null)) === previousId) return `Put back: ${previousId} is live again.`;
  }
  throw new Error(`asked for ${previousId}, but it isn't live after a minute`);
}

// ── command line ───────────────────────────────────────────────────────────

function need(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

async function report(checks) {
  const problems = await untilGood(checks);
  if (problems.length) throw new Error(`the release isn't good:\n  ${problems.join("\n  ")}`);
  console.log("The release is live and good.");
}

const commands = {
  "built-check": async () => {
    const problems = builtProblems(need("DEPLOY_SHA"), (path) => readFileSync(`out${path}index.html`, "utf8"));
    if (problems.length) throw new Error(problems.join("\n  "));
    console.log("The built pages are stamped and have their headings.");
  },
  "site-live": async () => console.log(await site.live(cloudflare())),
  "site-check": () => report(siteChecks(need("DEPLOY_SHA"))),
  "site-put-back": async () => console.log(await putBack(site, process.env.PREVIOUS_ID, cloudflare())),
  "reunion-needed": async () => console.log(`needed=${await reunionNeeded(need("DEPLOY_SHA"))}`),
  "reunion-live": async () => console.log(await reunion.live(cloudflare())),
  "reunion-check": () => report(reunionChecks(need("DEPLOY_SHA"))),
  "reunion-put-back": async () => console.log(await putBack(reunion, process.env.PREVIOUS_ID, cloudflare())),
};

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const run = commands[process.argv[2]];
  if (!run) {
    console.error(`Use one of: ${Object.keys(commands).join(", ")}`);
    process.exit(2);
  }
  await run().catch((e) => {
    console.error(`${process.argv[2]}: ${e.message}`);
    process.exit(1);
  });
}
