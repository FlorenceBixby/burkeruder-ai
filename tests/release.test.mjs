import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  PAGES, REUNION, SITE, builtProblems, cloudflare, putBack, reunion, reunionChecks, reunionNeeded, site, siteChecks, untilGood,
} from "../scripts/release.mjs";

const NEW = "a".repeat(40), OLD = "b".repeat(40);
const quiet = async (fn) => {
  const log = console.log;
  console.log = () => {};
  try { return await fn(); } finally { console.log = log; }
};
const html = (sha, words) => `<html><head><meta name="x-deploy-sha" content="${sha}"></head><h1 class="x">The <em>${words}</em>\n page</h1></html>`;

// A pretend site. `answer(url, n)` may return a Response for the nth request; the clock only moves when asked to wait.
function world(answer = () => undefined) {
  let clock = 0, n = 0;
  return {
    now: () => clock,
    wait: async (ms) => { clock += ms; },
    fetch: async (url, init) => {
      const given = await answer(url, n++, clock, init);
      if (given) return given;
      if (url === `${SITE}/api/count`) return Response.json({ count: 4 });
      const page = PAGES.find(([path]) => SITE + path === url);
      return page ? new Response(html(NEW, page[1])) : new Response("?", { status: 404 });
    },
  };
}
const check = (io) => quiet(() => untilGood(siteChecks(NEW, io), { io }));

test("a good release passes", async () => {
  assert.deepEqual(await check(world()), []);
});

test("the previous version answering for a while isn't held against the release", async () => {
  const io = world((url, _n, clock) => (clock < 200_000 && url.endsWith("/") ? new Response(html(OLD, "x")) : undefined));
  assert.deepEqual(await check(io), []);
});

test("a release that never shows up fails on time", async () => {
  const io = world((url) => (url.endsWith("/") ? new Response(html(OLD, "Burke Ruder")) : undefined));
  const problems = await check(io);
  assert.equal(problems.length, PAGES.length);
  assert.match(problems[0], /shows version b+/);
  assert.ok(io.now() <= 400_000);
});

test("one broken page, a wrong heading, a bad count or a dropped connection fails the release", async () => {
  const only = (suffix, make) => world((url) => (url === SITE + suffix ? make() : undefined));
  for (const [io, expected] of [
    [only("/crew/", () => new Response("no", { status: 500 })), /^\/crew\/: answered 500/],
    [only("/join/", () => new Response(html(NEW, "Something else"))), /^\/join\/: the heading doesn't say/],
    [only("/api/count", () => Response.json({ error: "x" })), /^\/api\/count: didn't give a whole number/],
    [only("/", () => { throw new Error("socket closed"); }), /^\/: socket closed/],
  ]) {
    const problems = await check(io);
    assert.equal(problems.length, 1);
    assert.match(problems[0], expected);
  }
});

test("a page that needs a few seconds is given them", async () => {
  const io = world((url, _n, clock) => (url === `${SITE}/crew/` && clock < 30_000 ? new Response("", { status: 404 }) : undefined));
  assert.deepEqual(await check(io), []);
});

test("built pages are checked for the stamp and heading before anything is published", () => {
  const words = Object.fromEntries(PAGES);
  assert.deepEqual(builtProblems(NEW, (path) => html(NEW, words[path])), []);
  assert.equal(builtProblems(NEW, (path) => html("local", words[path])).length, PAGES.length);
  assert.deepEqual(builtProblems(NEW, (path) => { if (path === "/join/") throw new Error("missing"); return html(NEW, words[path]); }), ["/join/: missing"]);
});

const gazette = (sha) => new Response("The Reunion Gazette", { headers: sha ? { "x-deploy-sha": sha } : {} });

test("the reunion page is released only when the live one is from another commit", async () => {
  assert.equal(await reunionNeeded(NEW, world(() => gazette(NEW))), false);
  assert.equal(await reunionNeeded(NEW, world(() => gazette(OLD))), true);
  assert.equal(await reunionNeeded(NEW, world(() => gazette())), true, "no stamp yet");
  assert.equal(await reunionNeeded(NEW, world((_u, n) => (n < 2 ? new Response("", { status: 502 }) : gazette(NEW)))), false);
  await assert.rejects(reunionNeeded(NEW, world(() => new Response("", { status: 502 }))), /answered 502/);
});

test("the reunion page has to show the new version three times running", async () => {
  const io = world((_u, n) => gazette(n < 4 && n % 2 ? OLD : NEW));
  assert.deepEqual(await quiet(() => untilGood(reunionChecks(NEW, io), { io })), []);
  const never = world(() => gazette(OLD));
  assert.equal((await quiet(() => untilGood(reunionChecks(NEW, never), { io: never }))).length, 1);
});

test("the reunion page itself reports the stamp it was published with", async () => {
  const { default: worker } = await import("../reunion-site/worker.js");
  assert.equal((await worker.fetch(new Request(REUNION), { DEPLOY_SHA: NEW })).headers.get("x-deploy-sha"), NEW);
  assert.equal((await worker.fetch(new Request(REUNION))).headers.get("x-deploy-sha"), "local");
});

// A pretend Cloudflare account with one site and one Worker.
function account({ live, sticks = true, refuse = false }) {
  const calls = [];
  const io = world(async (url, _n, _clock, init) => {
    const path = url.replace("https://api.cloudflare.com/client/v4/accounts/acct", "");
    calls.push(`${init.method} ${path}`);
    assert.equal(init.headers.Authorization, "Bearer key");
    if (refuse) return Response.json({ success: false, errors: [{ code: 10000, message: "Authentication error" }], result: { hidden: "setting" } });
    if (init.method === "POST") {
      if (sticks) live = path.includes("rollback") ? path.split("/").at(-2) : JSON.parse(init.body).versions[0].version_id;
      return Response.json({ success: true, result: {} });
    }
    return Response.json({ success: true, result: path.startsWith("/pages")
      ? { canonical_deployment: { id: live } }
      : { deployments: [
        { created_on: "2026-01-01T00:00:00Z", versions: [{ version_id: "ancient", percentage: 100 }] },
        { created_on: "2026-12-01T00:00:00Z", versions: [{ version_id: live, percentage: 100 }] },
      ] } });
  });
  return { io, calls, cf: cloudflare({ CLOUDFLARE_ACCOUNT_ID: "acct", CLOUDFLARE_API_TOKEN: "key" }, io) };
}

test("putting back returns the previous version and confirms it", async () => {
  for (const target of [site, reunion]) {
    const { io, cf, calls } = account({ live: "new" });
    assert.match(await putBack(target, "old", cf, io), /^Put back: old is live again/);
    assert.equal(calls.filter((c) => c.startsWith("POST")).length, 1);
    assert.equal(await target.live(cf), "old");
  }
});

test("putting back does nothing when the release never went live", async () => {
  const { io, cf, calls } = account({ live: "old" });
  assert.match(await putBack(site, "old", cf, io), /nothing to put back/);
  assert.ok(!calls.some((c) => c.startsWith("POST")));
});

test("putting back fails loudly when it can't be done, without showing settings", async () => {
  const stuck = account({ live: "new", sticks: false });
  await assert.rejects(putBack(site, "old", stuck.cf, stuck.io), /isn't live after a minute/);
  await assert.rejects(putBack(site, "", stuck.cf, stuck.io), /wasn't recorded/);
  const refused = account({ live: "new", refuse: true });
  await assert.rejects(putBack(site, "old", refused.cf, refused.io), (e) => /10000 Authentication error/.test(e.message) && !/hidden/.test(e.message));
});

test("workflows give keys only to the steps that talk to Cloudflare", () => {
  for (const file of ["ci.yml", "backup-worker.yml"]) {
    const text = readFileSync(new URL(`../.github/workflows/${file}`, import.meta.url), "utf8");
    const steps = text.split(/\n {6}- /);
    const keyed = steps.filter((s) => s.includes("secrets."));
    assert.ok(keyed.length > 0, file);
    for (const s of keyed) assert.match(s, /release\.mjs (site|reunion)-(live|put-back)|npx --no-install wrangler/, `${file}: ${s}`);
    assert.ok(!steps[0].includes("secrets."), `${file}: no key for a whole workflow`);
    // Every job that holds a key installs packages without running their scripts, from main only.
    for (const job of text.split(/\n {2}(?=[\w-]+:\n {4})/).slice(1).filter((j) => j.includes("secrets."))) {
      assert.match(job, /if: github\.ref == 'refs\/heads\/main'/);
      assert.ok(!/npm ci(?! --ignore-scripts)/.test(job), file);
      assert.match(job, /environment: production/);
    }
  }
});
