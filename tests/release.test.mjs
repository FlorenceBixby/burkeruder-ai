import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PAGES, REUNION, SITE, builtProblems, builtStamp, cloudflare, noteAdded, putBack, reunion, reunionChecks, reunionNeeded, site, siteChecks, untilGood,
} from "../scripts/release.mjs";
import { fillPolicy, pageHeaders } from "../scripts/content-policy.mjs";

const COMMIT = "a".repeat(40), OTHER = "b".repeat(40);
const NEW = `${COMMIT}.200.1`, OLD = `${OTHER}.100.1`;
const quiet = async (fn) => {
  const log = console.log;
  console.log = () => {};
  try { return await fn(); } finally { console.log = log; }
};
// A page as Cloudflare sends it: with the hashes of its own inline scripts and styles, and
// the scripts Cloudflare adds, which have an address.
const POLICY = fillPolicy(readFileSync(new URL("../public/_headers", import.meta.url), "utf8"), { "a.html": "<script>theme()</script><style>a{}</style>" });
const POLICY_HEADER = pageHeaders(POLICY).filter(([name]) => name === "Content-Security-Policy").map(([, value]) => value).join(", ");
const sent = (body, policy = { "Content-Security-Policy": POLICY_HEADER }) => new Response(body, { headers: policy });
const ADDED = '<script data-cfasync="false" src="/cdn-cgi/scripts/5c5dd728/cloudflare-static/email-decode.min.js"></script><script type="module" src="https://static.cloudflareinsights.com/beacon.min.js/v1" integrity="sha512-x" data-cf-beacon=\'{"token":"x"}\'></script>';
const html = (sha, words) => `<html><head><meta name="x-deploy-sha" content="${sha}"><script>theme()</script><style>a{}</style></head><h1 class="x">The <em>${words}</em>\n page</h1>${ADDED}</html>`;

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
      return page ? sent(html(NEW, page[1])) : new Response("?", { status: 404 });
    },
  };
}
const words = Object.fromEntries(PAGES);
const built = (path) => html(NEW, words[path]);
const check = (io, added = new Set(), read = built) => quiet(() => untilGood(siteChecks(NEW, io, read, added), { io }));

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
  assert.match(problems[0], /shows version b+\.100\.1/);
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

const crewIs = (make) => world((url) => (url === `${SITE}/crew/` ? make() : undefined));
const crewPage = html(NEW, "Team Zissou");
const HASH = /'sha256-[^']+'/;

test("a live policy that stops our own page fails the release, with the page and the reason", async () => {
  const withPolicy = (value) => () => sent(crewPage, { "Content-Security-Policy": value });
  for (const [make, expected] of [
    [withPolicy(POLICY_HEADER.replace(HASH, "")), /^\/crew\/: .*no hash for the inline script "theme\(\)"/],
    [withPolicy(POLICY_HEADER.replace(/(style-src-elem [^;]*)'sha256-[^']+'/, "$1")), /^\/crew\/: .*inline style "a\{\}"/],
    // An addition beside it doesn't excuse our own page.
    [() => sent(crewPage + "<script>added()</script>", { "Content-Security-Policy": POLICY_HEADER.replace(HASH, "") }), /"theme\(\)"/],
    [() => sent(crewPage, {}), /^\/crew\/: came without the content policy/],
    [withPolicy("base-uri 'self'"), /^\/crew\/: came without the content policy/],
    // Browsers apply every policy a page comes with.
    [withPolicy(`${POLICY_HEADER}, script-src 'none'`), /inline script "theme\(\)"/],
    [withPolicy(`script-src 'none', ${POLICY_HEADER}`), /inline script "theme\(\)"/],
    [withPolicy(`${POLICY_HEADER}, default-src 'none'`), /inline script "theme\(\)"/],
    [withPolicy(`${POLICY_HEADER}, script-src-elem 'none'`), /inline script "theme\(\)"/],
    [withPolicy(`${POLICY_HEADER}, style-src 'self'`), /inline style "a\{\}"/],
  ]) {
    const added = new Set();
    const problems = await check(crewIs(make), added);
    assert.equal(problems.length, 1);
    assert.match(problems[0], expected);
  }
});

test("something added to a live page is named, and the release stays", async () => {
  for (const [addition, expected] of [
    ["<script>added()</script>", /^\/crew\/: .*inline script "added\(\)"/],
    ["<style>b{}</style>", /^\/crew\/: .*inline style "b\{\}"/],
    ['<script src="https://cdn.example/x.js"></script>', /^\/crew\/: .*cdn\.example/],
    ['<script src="https://cdn.example/\n::x"></script>', /^\/crew\/: [^\n]*$/],
  ]) {
    const added = new Set();
    assert.deepEqual(await check(crewIs(() => sent(crewPage + addition)), added), []);
    assert.equal(added.size, 1);
    assert.match([...added][0], expected);
  }
  const none = new Set();
  await check(world(), none);
  assert.equal(none.size, 0, "the scripts Cloudflare adds today fit the policy");
});

test("an addition is handed to the next steps, or the check fails", () => {
  const dir = mkdtempSync(join(tmpdir(), "added-"));
  const error = console.error;
  const said = [];
  console.error = (line) => said.push(line);
  try {
    const file = join(dir, "output");
    writeFileSync(file, "");
    noteAdded(new Set(), { GITHUB_OUTPUT: file });
    noteAdded(new Set(), {});
    assert.equal(readFileSync(file, "utf8") + said.join(), "");
    noteAdded(new Set(["/crew/: x"]), { GITHUB_OUTPUT: file });
    assert.equal(readFileSync(file, "utf8"), "added=true\n");
    assert.match(said.join("\n"), /stays live[\s\S]*Cloudflare dashboard[\s\S]*\/crew\/: x/);
    assert.throws(() => noteAdded(new Set(["/crew/: x"]), {}), /\/crew\/: x/);
    assert.throws(() => noteAdded(new Set(["/crew/: x"]), { GITHUB_OUTPUT: dir }));
  } finally {
    console.error = error;
    rmSync(dir, { recursive: true });
  }
});

test("a policy that only reports, an old page or one wrong answer doesn't fail a good release", async () => {
  const report = { "Content-Security-Policy": "base-uri 'self'", "Content-Security-Policy-Report-Only": "default-src 'self'; script-src 'self'" };
  assert.deepEqual(await check(world((url) => { const page = PAGES.find(([path]) => SITE + path === url); return page && sent(html(NEW, page[1]), report); })), []);
  // The previous version is waited for, whatever its policy says.
  const io = world((url, _n, clock) => (clock < 200_000 && url.endsWith("/") ? sent(html(OLD, "x"), {}) : undefined));
  assert.deepEqual(await check(io), []);
  const once = world((url, _n, clock) => (clock === 0 && url === `${SITE}/crew/` ? sent(html(NEW, "Team Zissou"), {}) : undefined));
  assert.deepEqual(await check(once), []);
});

test("the live pages are asked for the way a browser does, so what Cloudflare adds is seen", async () => {
  const asked = [];
  await check(world((url, _n, _clock, init) => { if (url.endsWith("/")) asked.push(init?.headers?.Accept); }));
  assert.deepEqual(asked, PAGES.map(() => "text/html"));
});

test("a page that needs a few seconds is given them", async () => {
  const io = world((url, _n, clock) => (url === `${SITE}/crew/` && clock < 30_000 ? new Response("", { status: 404 }) : undefined));
  assert.deepEqual(await check(io), []);
});

test("built pages are checked for the stamp and heading before anything is published", () => {
  assert.deepEqual(builtProblems(NEW, (path) => html(NEW, words[path])), []);
  assert.equal(builtProblems(NEW, (path) => html("local", words[path])).length, PAGES.length);
  assert.deepEqual(builtProblems(NEW, (path) => { if (path === "/join/") throw new Error("missing"); return html(NEW, words[path]); }), ["/join/: missing"]);
});

test("a rebuild of the same commit isn't mistaken for the version it replaces", async () => {
  for (const before of [`${COMMIT}.199.1`, `${COMMIT}.200.2`, COMMIT]) {
    const io = world((url) => { const page = PAGES.find(([path]) => SITE + path === url); return page && new Response(html(before, page[1])); });
    assert.equal((await check(io)).length, PAGES.length, before);
    const page = world(() => gazette(before));
    assert.equal((await quiet(() => untilGood(reunionChecks(NEW, page), { io: page }))).length, 1, before);
  }
});

test("the stamp to wait for is read from the built pages, and has to be from this commit", () => {
  const built = (stamp, other = stamp) => (path) => html(path === "/join/" ? other : stamp, words[path]);
  assert.equal(builtStamp(COMMIT, built(NEW)), NEW);
  assert.throws(() => builtStamp(OTHER, built(NEW)), /are from a+, not b+/);
  assert.throws(() => builtStamp(COMMIT, built(NEW, OLD)), /\/join\/: shows version b/);
  for (const bad of ["local", COMMIT, `${COMMIT}..`]) assert.throws(() => builtStamp(COMMIT, built(bad)), /no usable stamp/);
});

const gazette = (sha) => new Response("The Reunion Gazette", { headers: sha ? { "x-deploy-sha": sha } : {} });

test("the reunion page is released only when the live one is from another commit", async () => {
  assert.equal(await reunionNeeded(COMMIT, world(() => gazette(NEW))), false);
  assert.equal(await reunionNeeded(COMMIT, world(() => gazette(`${COMMIT}.7.3`))), false, "same commit, earlier run");
  assert.equal(await reunionNeeded(COMMIT, world(() => gazette(OLD))), true);
  assert.equal(await reunionNeeded(COMMIT, world(() => gazette())), true, "no stamp yet");
  assert.equal(await reunionNeeded(COMMIT, world((_u, n) => (n < 2 ? new Response("", { status: 502 }) : gazette(NEW)))), false);
});

test("a reunion page that is down is released, so a release can repair it", async () => {
  const said = console.error;
  console.error = () => {};
  try {
    for (const down of [() => new Response("", { status: 502 }), () => new Response("error 1101"), () => { throw new Error("socket closed"); }]) {
      assert.equal(await reunionNeeded(COMMIT, world(down)), true);
    }
  } finally { console.error = said; }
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
function account({ live, sticks = true, refuse = false, later, lose = 0 }) {
  const calls = [];
  const io = world(async (url, _n, clock, init) => {
    const path = url.replace("https://api.cloudflare.com/client/v4/accounts/acct", "");
    calls.push(`${init.method} ${path}`);
    assert.equal(init.headers.Authorization, "Bearer key");
    if (later && clock >= later.at) { live = later.id; later = undefined; }
    if (lose-- > 0) return new Response("<html>502</html>", { status: 502 });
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
  assert.match(await putBack(site, "old", cf, io), /^Nothing to put back: old stayed live for the 90 seconds/);
  assert.ok(!calls.some((c) => c.startsWith("POST")));
});

test("a publish that was cut off but goes live a little later is still put back", async () => {
  for (const target of [site, reunion]) for (const at of [1000, 40_000, 85_000]) {
    const { io, cf, calls } = account({ live: "old", later: { at, id: "new" } });
    assert.match(await putBack(target, "old", cf, io), /^Put back: old is live again/);
    assert.equal(calls.filter((c) => c.startsWith("POST")).length, 1);
    // A cancelled job gets five minutes for its last steps.
    assert.ok(io.now() < 240_000);
  }
});

test("a lost answer from Cloudflare doesn't stop the put-back", async () => {
  const { io, cf } = account({ live: "new", lose: 2 });
  assert.match(await putBack(site, "old", cf, io), /^Put back/);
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

const workflow = (file) => readFileSync(new URL(`../.github/workflows/${file}`, import.meta.url), "utf8");
const jobsOf = (text) => Object.fromEntries(text.split(/\n {2}(?=[\w-]+:\n {4})/).slice(1).map((j) => [j.split(":")[0], j]));

test("the site goes back unless its check passed, and an addition alone turns the run red", () => {
  const steps = jobsOf(workflow("ci.yml"))["release-site"].split(/\n {6}(?=- )/).slice(1);
  const find = (words) => { const at = steps.findIndex((s) => s.includes(words)); assert.ok(at >= 0, words); return at; };
  const live = find("release.mjs site-check"), back = find("release.mjs site-put-back"), red = find("exit 1");
  assert.ok(live < back && back < red);
  assert.match(steps[live], /\n {8}id: live\n/);
  assert.ok(!/continue-on-error/.test(steps[live] + steps[back] + steps[red]));
  const runs = (step, before, outcome, added) => {
    const condition = /\n {8}if: (.*)/.exec(step)[1];
    // Without a status function a step needs every step before it to have passed.
    const passed = outcome === "success" || /always\(\)/.test(condition);
    return passed && new Function("steps", "always", `return ${condition}`)({ before: { outcome: before }, live: { outcome, outputs: added ? { added } : {} } }, () => true);
  };
  for (const [before, outcome, added, goesBack, turnsRed] of [
    ["success", "success", undefined, false, false],
    ["success", "success", "true", false, true],
    ["success", "failure", undefined, true, false],
    ["success", "failure", "true", true, false],
    ["success", "cancelled", undefined, true, false],
    ["success", "skipped", undefined, true, false],
    ["skipped", "skipped", undefined, false, false],
  ]) {
    assert.equal(runs(steps[back], before, outcome, added), goesBack, `back: ${before} ${outcome} ${added}`);
    assert.equal(runs(steps[red], before, outcome, added), turnsRed, `red: ${before} ${outcome} ${added}`);
  }
});

// A job can be run again on its own, days later, with the answers its earlier jobs gave then.
test("each release job checks for itself that its commit is still the newest on main", () => {
  const jobs = jobsOf(workflow("ci.yml"));
  const dir = mkdtempSync(join(tmpdir(), "newest-"));
  try {
    writeFileSync(join(dir, "git"), `#!/bin/sh\n[ "$1 $2 $3" = "ls-remote https://github.com/me/it refs/heads/main" ] && printf '%s\\trefs/heads/main\\n' "$MAIN_IS"\n`);
    chmodSync(join(dir, "git"), 0o755);
    for (const name of ["release-site", "release-reunion"]) {
      const steps = jobs[name].split(/\n {6}(?=- )/).slice(1);
      const at = steps.findIndex((s) => /\n {8}id: newest\n/.test(s));
      assert.ok(at >= 0, `${name} has the check`);
      const script = steps[at].split("run: |\n")[1].replace(/^ {10}/gm, "");
      for (const [main, expected] of [[COMMIT, "yes=true\n"], [OTHER, ""], ["", ""]]) {
        const out = join(dir, "output");
        writeFileSync(out, "");
        const ran = spawnSync("bash", ["-e", "-c", script], { encoding: "utf8", env: { PATH: `${dir}:${process.env.PATH}`, MAIN_IS: main, GITHUB_SHA: COMMIT, GITHUB_OUTPUT: out, GITHUB_SERVER_URL: "https://github.com", GITHUB_REPOSITORY: "me/it" } });
        assert.equal(ran.status, 0, ran.stderr);
        assert.equal(readFileSync(out, "utf8"), expected, `${name}, main at ${main || "nothing"}`);
      }
      // Nothing that looks at or changes Cloudflare runs before the check, or without its yes.
      // The put-back steps depend on "before", which does.
      for (const [i, step] of steps.entries()) {
        if (!/release\.mjs|wrangler/.test(step)) continue;
        assert.ok(i > at, `${name}: after the check: ${step}`);
        assert.match(step, /if: (steps\.newest\.outputs\.yes == 'true'|steps\.page\.outputs\.needed == 'true'|always\(\) && steps\.before\.outcome == 'success' && )/);
      }
      if (name === "release-reunion") assert.match(steps.find((s) => /id: page\n/.test(s)), /if: steps\.newest\.outputs\.yes == 'true'/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the reunion release looks at every file the page is made from", () => {
  const worker = readFileSync(new URL("../reunion-site/worker.js", import.meta.url), "utf8");
  const made = ["worker.js", "wrangler.toml", ...[...worker.matchAll(/^import .* from "\.\/([^"]+)";$/gm)].map((m) => m[1])];
  assert.ok(made.length > 2, "the page imports a file of its own");
  const looked = workflow("ci.yml").match(/SHA=\$\(git log -1 --format=%H -- ([^)]+)\)/)[1].split(" ");
  assert.deepEqual(looked.sort(), made.map((f) => `reunion-site/${f}`).sort());
});
