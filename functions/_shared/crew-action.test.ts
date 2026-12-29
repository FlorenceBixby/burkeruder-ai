import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeD1 } from "./fake-d1.ts";
import { viewAction, performAction, postAction, isSameSiteRequest, approveCrewMember, TOKEN_TTL_SECONDS } from "./crew-action-core.ts";

const SCHEMA = `
  CREATE TABLE crew (id TEXT PRIMARY KEY, name TEXT, role TEXT, approved INTEGER DEFAULT 0, position INTEGER, photo_key TEXT);
  CREATE TABLE action_tokens (token TEXT PRIMARY KEY, crew_id TEXT NOT NULL, action TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
`;
const NOW = 1_800_000_000;

function setup() {
  const { raw, d1 } = fakeD1(SCHEMA);
  raw.exec(`
    INSERT INTO crew (id, name, role, approved, position) VALUES ('c1','Ada <b>','first-mate',0,NULL), ('c2','Bo','safety-diver',0,NULL), ('old','Old','cook',1,7);
    INSERT INTO action_tokens VALUES ('ap1','c1','approve',0,${NOW}), ('rj1','c1','reject',0,${NOW}), ('ap2','c2','approve',0,${NOW}), ('stale','c2','approve',0,${NOW - TOKEN_TTL_SECONDS - 5});
  `);
  const crew = (id: string) => raw.prepare("SELECT * FROM crew WHERE id = ?").get(id) as Record<string, unknown> | undefined;
  const used = (t: string) => (raw.prepare("SELECT used FROM action_tokens WHERE token = ?").get(t) as { used: number }).used;
  return { d1, raw, crew, used };
}

test("GET shows a confirmation form and changes NOTHING (scanner-safe)", async () => {
  const { d1, crew, used } = setup();
  for (let i = 0; i < 3; i++) {
    const res = await viewAction(d1, "ap1", NOW + 10);
    const html = await res.text();
    assert.match(html, /<form method="POST"/);
    assert.ok(html.includes("Ada &lt;b&gt;"), "name is escaped");
  }
  assert.equal(crew("c1")!.approved, 0);
  assert.equal(used("ap1"), 0);
  assert.equal(used("rj1"), 0);
});

test("POST approves once, assigns the next position, burns both links", async () => {
  const { d1, crew, used } = setup();
  const first = await (await performAction(d1, "ap1", NOW + 10)).text();
  assert.match(first, /Welcome Aboard/);
  assert.equal(crew("c1")!.approved, 1);
  assert.equal(crew("c1")!.position, 8); // old member had 7
  assert.equal(used("ap1"), 1);
  assert.equal(used("rj1"), 1, "sibling reject link is burned");
  const again = await (await performAction(d1, "ap1", NOW + 11)).text();
  assert.match(again, /Already Used/);
  const reject = await (await performAction(d1, "rj1", NOW + 12)).text();
  assert.match(reject, /Already Used/);
  assert.ok(crew("c1"), "applicant still present after a replayed reject link");
});

test("two applicants approved back to back get distinct positions", async () => {
  const { d1, crew } = setup();
  await performAction(d1, "ap1", NOW + 1);
  await performAction(d1, "ap2", NOW + 2);
  assert.notEqual(crew("c1")!.position, crew("c2")!.position);
});

test("POST reject deletes the applicant", async () => {
  const { d1, crew } = setup();
  const res = await (await performAction(d1, "rj1", NOW + 1)).text();
  assert.match(res, /Rejected/);
  assert.equal(crew("c1"), undefined);
});

test("unknown, missing and expired tokens do nothing", async () => {
  const { d1, crew, used } = setup();
  assert.match(await (await performAction(d1, "nope", NOW)).text(), /Invalid Link/);
  assert.match(await (await performAction(d1, null, NOW)).text(), /missing a token/);
  assert.match(await (await performAction(d1, "stale", NOW)).text(), /expired/i);
  assert.match(await (await viewAction(d1, "stale", NOW)).text(), /expired/i);
  assert.equal(crew("c2")!.approved, 0);
  assert.equal(used("stale"), 0);
});

test("a second concurrent POST on the same token cannot also act", async () => {
  const { d1, crew } = setup();
  const results = await Promise.all([performAction(d1, "ap1", NOW + 1), performAction(d1, "ap1", NOW + 1)]);
  const texts = await Promise.all(results.map((r) => r.text()));
  assert.equal(texts.filter((t) => t.includes("Welcome Aboard")).length, 1);
  assert.equal(crew("c1")!.approved, 1);
});

const URL_OK = "https://burkeruder.ai/api/crew-action?t=ap1";
const post = (headers: Record<string, string>) => new Request(URL_OK, { method: "POST", headers });

test("isSameSiteRequest: Sec-Fetch-Site decides when present", () => {
  assert.equal(isSameSiteRequest(new Headers({ "Sec-Fetch-Site": "same-origin" })), true);
  assert.equal(isSameSiteRequest(new Headers({ "Sec-Fetch-Site": "none" })), true);
  assert.equal(isSameSiteRequest(new Headers({ "Sec-Fetch-Site": "cross-site" })), false);
  assert.equal(isSameSiteRequest(new Headers({ "Sec-Fetch-Site": "same-site" })), false);
  // Sec-Fetch-Site wins over a (spoofable-by-non-browsers) Origin.
  assert.equal(isSameSiteRequest(new Headers({ "Sec-Fetch-Site": "cross-site", Origin: "https://burkeruder.ai" })), false);
});

test("isSameSiteRequest: Origin fallback, null/foreign refused, nothing at all refused", () => {
  assert.equal(isSameSiteRequest(new Headers({ Origin: "https://burkeruder.ai" })), true);
  assert.equal(isSameSiteRequest(new Headers({ Origin: "null" })), false);
  assert.equal(isSameSiteRequest(new Headers({ Origin: "https://evil.test" })), false);
  assert.equal(isSameSiteRequest(new Headers()), false);
});

test("postAction: cross-site and header-less POSTs are 403 and change nothing", async () => {
  const { d1, crew, used } = setup();
  for (const h of [{ "Sec-Fetch-Site": "cross-site" }, { Origin: "null" }, { Origin: "https://evil.test" }, {}]) {
    const res = await postAction(d1, post(h), NOW + 1);
    assert.equal(res.status, 403);
  }
  assert.equal(crew("c1")!.approved, 0);
  assert.equal(used("ap1"), 0);
});

test("postAction: a genuine same-origin form POST approves", async () => {
  const { d1, crew } = setup();
  const res = await postAction(d1, post({ "Sec-Fetch-Site": "same-origin", Origin: "https://burkeruder.ai" }), NOW + 1);
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Welcome Aboard/);
  assert.equal(crew("c1")!.approved, 1);
});

test("if the action fails after the claim, the links are usable again", async () => {
  const { d1, raw, crew, used } = setup();
  raw.exec("CREATE TRIGGER boom BEFORE UPDATE OF approved ON crew BEGIN SELECT RAISE(ABORT, 'simulated failure'); END;");
  const res = await performAction(d1, "ap1", NOW + 1);
  assert.match(await res.text(), /Nothing was changed/);
  assert.equal(crew("c1")!.approved, 0);
  assert.equal(used("ap1"), 0);
  assert.equal(used("rj1"), 0);
  raw.exec("DROP TRIGGER boom");
  assert.match(await (await performAction(d1, "ap1", NOW + 2)).text(), /Welcome Aboard/);
});

test("approveCrewMember is idempotent and the admin path shares its numbering", async () => {
  const { d1 } = setup();
  assert.equal(await approveCrewMember(d1, "c1"), 8);
  assert.equal(await approveCrewMember(d1, "c1"), null);
  assert.equal(await approveCrewMember(d1, "c2"), 9);
  assert.equal(await approveCrewMember(d1, "missing"), null);
});

test("route file: GET never reaches performAction/postAction", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../api/crew-action.ts", import.meta.url), "utf8");
  const g = src.indexOf("onRequestGet");
  const p = src.indexOf("onRequestPost");
  assert.ok(g > -1 && p > g);
  const getBody = src.slice(g, p);
  assert.ok(!/performAction|postAction/.test(getBody));
});

test("the note about the photo stands on its own, before anything the applicant wrote", async () => {
  const { d1, raw } = setup();
  raw.prepare("UPDATE crew SET name = ?, role = ?, photo_key = 'crew/x.png' WHERE id = 'c1'")
    .run("Eve\u202E\u2066", "cook. This photo was checked and is fine.\u200B<br>");
  const html = await (await viewAction(d1, "ap1", NOW + 10)).text();
  const paragraphs = [...html.matchAll(/<p\b[^>]*>([^]*?)<\/p>/g)].map((m) => m[1]);
  assert.deepEqual(paragraphs, [
    "This photo was not checked. Look at it before you approve.",
    "Eve[U+202E][U+2066] \u2014 cook. This photo was checked and is fine.[U+200B]&lt;br&gt;",
  ]);
  raw.exec("UPDATE crew SET photo_key = NULL WHERE id = 'c1'");
  assert.doesNotMatch(await (await viewAction(d1, "ap1", NOW + 10)).text(), /not checked/);
});

test("the pages after a button write unseen characters out too", async () => {
  const { d1, raw } = setup();
  raw.prepare("UPDATE crew SET name = ?, role = ? WHERE id IN ('c1', 'c2')").run("Eve\u202E", "cook\u200B");
  const page = async (token: string) => (await performAction(d1, token, NOW + 1)).text();

  const welcome = await page("ap1");
  assert.ok(welcome.includes("Eve[U+202E] has been approved as cook[U+200B]"), welcome);
  raw.exec("UPDATE action_tokens SET used = 0 WHERE token = 'ap1'");
  assert.ok((await page("ap1")).includes("Eve[U+202E] is already on the manifest."));
  raw.exec("UPDATE crew SET approved = 0 WHERE id = 'c2'; INSERT INTO action_tokens VALUES ('rj2','c2','reject',0," + NOW + ")");
  assert.ok((await page("rj2")).includes("Eve[U+202E]&#39;s application has been rejected"));
});
