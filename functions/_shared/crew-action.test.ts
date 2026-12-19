import { test } from "node:test";
import assert from "node:assert/strict";
import { fakeD1 } from "./fake-d1.ts";
import { viewAction, performAction, TOKEN_TTL_SECONDS } from "./crew-action-core.ts";

const SCHEMA = `
  CREATE TABLE crew (id TEXT PRIMARY KEY, name TEXT, role TEXT, approved INTEGER DEFAULT 0, position INTEGER);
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

test("the crew-action endpoint exports GET and POST handlers separately", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../api/crew-action.ts", import.meta.url), "utf8");
  const getStart = src.indexOf("onRequestGet");
  const postStart = src.indexOf("onRequestPost");
  assert.ok(getStart > -1 && postStart > getStart);
  assert.ok(!src.slice(getStart, postStart).includes("performAction"), "GET must never call performAction");
  assert.ok(src.includes("Origin"), "POST checks Origin");
});
