// Release steps for .github/workflows/ci.yml. Each command is one CI step:
//
//   node scripts/release.mjs built-check        the built pages in out/ carry DEPLOY_STAMP, their headings and a fitting content policy
//   node scripts/release.mjs site-live          print the id of the live deployment
//   node scripts/release.mjs site-check         wait for the stamp in out/ to be live, then read the main pages
//                                               and check them against the content policy they came with
//   node scripts/release.mjs site-put-back      return to PREVIOUS_ID if something newer is live
//   node scripts/release.mjs reunion-needed     print "needed=true" unless the live reunion page is from commit PAGE_SHA
//   node scripts/release.mjs reunion-live       print the live version id of the reunion Worker
//   node scripts/release.mjs reunion-check      wait for DEPLOY_STAMP to be live on the reunion page
//   node scripts/release.mjs reunion-put-back   return the reunion Worker to PREVIOUS_ID
//
// A stamp is "commit.run.attempt". The commit alone isn't enough: a rebuild publishes the same
// commit again, and the version it replaces would look like the new one.
//
// Only the "live" and "put-back" commands use the Cloudflare key.

import { appendFileSync, readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { checkFolder, livePageProblems } from "./content-policy.mjs";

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

const commitOf = (stamp) => stamp?.split(".")[0];

function checkPage(html, expected, words) {
  const stamp = stampOn(html);
  if (stamp !== expected) throw new NotYet(`shows version ${stamp ?? "without a stamp"}`);
  const heading = (/<h1[^>]*>([\s\S]*?)<\/h1>/.exec(html)?.[1] ?? "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
  if (!heading.includes(words)) throw new Error(`the heading doesn't say "${words}"`);
}

export function builtProblems(stamp, read) {
  return PAGES.flatMap(([path, words]) => {
    try { checkPage(read(path), stamp, words); return []; } catch (e) { return [`${path}: ${e.message}`]; }
  });
}

/** The stamp to wait for, from the very pages that were published. */
export function builtStamp(commit, read) {
  const stamp = stampOn(read("/"));
  if (!/^[0-9a-f]{40}\.\d+\.\d+$/.test(stamp ?? "")) throw new Error(`the built pages have no usable stamp (${stamp ?? "none"})`);
  if (commitOf(stamp) !== commit) throw new Error(`the built pages are from ${commitOf(stamp)}, not ${commit}`);
  const problems = builtProblems(stamp, read);
  if (problems.length) throw new Error(problems.join("\n  "));
  return stamp;
}

// `added` collects what a live page holds beyond the page we built and the policy stops. The
// release isn't to blame for that, and the version before it would show the same.
export function siteChecks(stamp, io = outside, read = readBuilt, added = new Set()) {
  const page = async (path, words) => {
    // Asked for as a page, the way a browser does: Cloudflare adds its analytics script only then.
    const res = await io.fetch(SITE + path, { headers: { Accept: "text/html" } });
    if (res.status !== 200) throw new Error(`answered ${res.status}`);
    const html = await res.text();
    checkPage(html, stamp, words);
    const own = livePageProblems(res.headers, read(path));
    if (own.length) throw new Error(own.join("; "));
    for (const problem of livePageProblems(res.headers, html)) added.add(`${path}: ${problem}`.replace(/\s+/g, " "));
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

// Says what was added and leaves "added=true" for the workflow, which then turns the run red and
// keeps the release. Without a place to leave it this fails, and the workflow goes back.
export function noteAdded(added, env = process.env) {
  if (!added.size) return;
  const message = [
    "The release is good and stays live, but the live pages hold something our build doesn't, and the content policy stops it.",
    "Look for a setting that adds it in the Cloudflare dashboard. It is:", ...added,
  ].join("\n  ");
  if (!env.GITHUB_OUTPUT) throw new Error(message);
  appendFileSync(env.GITHUB_OUTPUT, "added=true\n");
  console.error(message);
}

async function reunionStamp(io) {
  const res = await io.fetch(REUNION);
  const html = await res.text();
  if (res.status !== 200) throw new Error(`answered ${res.status}`);
  if (!html.includes("The Reunion Gazette")) throw new Error("isn't the reunion page");
  return res.headers.get("x-deploy-sha");
}

// True when the live reunion page wasn't made from the last commit that changed it. Asking
// the page itself means a missed or failed release is caught up by the next one. A page that
// is down or unreadable needs a release too: that may be what repairs it.
export async function reunionNeeded(commit, io = outside) {
  for (let i = 0; ; i++) {
    try {
      return commitOf(await reunionStamp(io)) !== commit;
    } catch (e) {
      if (i === 2) {
        console.error(`the live reunion page ${e.message}, so it is released again`);
        return true;
      }
      await io.wait(5000);
    }
  }
}

export function reunionChecks(expected, io = outside) {
  return [["reunion page", async () => {
    for (let i = 0; i < 3; i++) {
      if (i) await io.wait(1000);
      const stamp = await reunionStamp(io);
      if (stamp !== expected) throw new NotYet(`shows version ${stamp ?? "without a stamp"}`);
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
  // One lost answer mustn't stop the put-back.
  const live = async () => {
    for (let i = 0; ; i++) {
      try { return await target.live(cf); } catch (e) { if (i === 2) throw e; }
      await io.wait(2000);
    }
  };
  // A publish that was cut off can still go live a moment later, so watch before believing it didn't.
  const watch = 18;
  for (let i = 0; (await live()) === previousId; i++) {
    if (i === watch) return `Nothing to put back: ${previousId} stayed live for the ${(watch * 5000) / 1000} seconds this watched.`;
    await io.wait(5000);
  }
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

const readBuilt = (path) => readFileSync(`out${path}index.html`, "utf8");

const commands = {
  "built-check": async () => {
    const problems = [...builtProblems(need("DEPLOY_STAMP"), readBuilt), ...checkFolder("out")];
    if (problems.length) throw new Error(problems.join("\n  "));
    console.log("The built pages are stamped, have their headings and fit the content policy.");
  },
  "site-live": async () => console.log(await site.live(cloudflare())),
  "site-check": async () => {
    const added = new Set();
    await report(siteChecks(builtStamp(need("GITHUB_SHA"), readBuilt), outside, readBuilt, added));
    noteAdded(added);
  },
  "site-put-back": async () => console.log(await putBack(site, process.env.PREVIOUS_ID, cloudflare())),
  "reunion-needed": async () => console.log(`needed=${await reunionNeeded(need("PAGE_SHA"))}`),
  "reunion-live": async () => console.log(await reunion.live(cloudflare())),
  "reunion-check": () => report(reunionChecks(need("DEPLOY_STAMP"))),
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
