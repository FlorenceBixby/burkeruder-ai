import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { call, fakeD1 } from "./fake-d1.ts";
import { onRequest as reunion } from "../api/reunion.ts";

const SCHEMA = readFileSync(new URL("../../schema.sql", import.meta.url), "utf8");
const WORD = "Café 100%";
const TOKEN = "test-admin-token";
const URL_ = "https://burkeruder.ai/api/reunion";
const HOME = "2001:db8:1:2::";

function setup() {
  const { d1, raw } = fakeD1(SCHEMA);
  return { env: { DB: d1, REUNION_CODE: WORD, ADMIN_TOKEN: TOKEN }, raw };
}
const header = (word: string) => ({ "X-Reunion-Word": encodeURIComponent(word) });
const read = (env: object, headers: Record<string, string>, query = "", ip = `${HOME}1`) =>
  call(reunion, new Request(URL_ + query, { headers: { "CF-Connecting-IP": ip, ...headers } }), env);
const file = (env: object, body: object, headers: Record<string, string> = {}, ip = `${HOME}1`) =>
  call(reunion, new Request(URL_, { method: "POST", headers: { "CF-Connecting-IP": ip, "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) }), env);
const ballot = (name: string) => ({ name, attendees: [name], picks: { "2027-06-15": "yes" } });

test("the word is accepted in the header, and still in the older places", async () => {
  const { env } = setup();
  assert.equal((await read(env, header(WORD))).status, 200);
  assert.equal((await read(env, header(" cAFÉ 100% "))).status, 200);
  assert.equal((await read(env, {}, `?code=${encodeURIComponent(WORD)}`)).status, 200);
  assert.equal((await file(env, ballot("Test One"), header(WORD))).status, 200);
  assert.equal((await file(env, { ...ballot("Test Two"), code: WORD })).status, 200);
  assert.equal((await read({ ...env, REUNION_CODE: "plain" }, { "X-Reunion-Word": "plain" })).status, 200);
  assert.equal((await read({ ...env, REUNION_CODE: "50%" }, { "X-Reunion-Word": "50%" })).status, 200, "an unencoded percent sign is taken as typed");
});

test("the browser is told it may send the header", async () => {
  const { env } = setup();
  const res = await call(reunion, new Request(URL_, { method: "OPTIONS" }), env);
  assert.match(res.headers.get("Access-Control-Allow-Headers") ?? "", /X-Reunion-Word/);
});

test("wrong words: 100 an hour per home network, reading and filing together", async () => {
  const { env } = setup();
  for (let i = 0; i < 50; i++) {
    assert.equal((await read(env, header("nope"), "", `${HOME}${i + 1}`)).status, 401);
    assert.equal((await file(env, { ...ballot("Test"), code: "nope" })).status, 401);
  }
  const res = await read(env, header("nope"));
  assert.equal(res.status, 429);
  assert.match(((await res.json()) as { error: string }).error, /Wait an hour/);
  assert.equal((await file(env, ballot("Test"), header("nope"))).status, 429);
  assert.equal((await read(env, header(WORD), "", "2001:db8:1:3::1")).status, 200, "another home is unaffected");
});

test("a word sent many times at once still counts every time", async () => {
  const { env } = setup();
  const all = await Promise.all(Array.from({ length: 150 }, () => read(env, header("nope"))));
  assert.equal(all.filter((r) => r.status === 401).length, 100);
});

test("a big family on one connection: many reads, some typos, everyone files and amends", async () => {
  const { env, raw } = setup();
  for (let person = 0; person < 45; person++) {
    assert.equal((await read(env, header("tpyo"))).status, 401);
    assert.equal((await read(env, header("tpyo2"))).status, 401);
    for (let i = 0; i < 6; i++) assert.equal((await read(env, header(WORD))).status, 200);
    for (let i = 0; i < 4; i++) assert.equal((await file(env, ballot(`Person ${person}`), header(WORD))).status, 200);
  }
  assert.equal((raw.prepare("SELECT COUNT(*) AS n FROM reunion_rsvps").get() as { n: number }).n, 45);
});

test("an empty word isn't a try", async () => {
  const { env, raw } = setup();
  for (let i = 0; i < 3; i++) assert.equal((await read(env, {})).status, 401);
  assert.equal((await file(env, ballot("Test"))).status, 401);
  assert.equal((raw.prepare("SELECT COUNT(*) AS n FROM rate_limits").get() as { n: number }).n, 0);
});

test("the poll works without the counter", async () => {
  const { env, raw } = setup();
  raw.exec("DROP TABLE rate_limits");
  const quiet = console.error;
  console.error = () => {};
  try {
    assert.equal((await read(env, header(WORD))).status, 200);
    assert.equal((await file(env, ballot("Test"), header(WORD))).status, 200);
    assert.equal((await read(env, header("nope"))).status, 401);
  } finally {
    console.error = quiet;
  }
});

test("no word set up: says so, whatever is sent", async () => {
  const { env } = setup();
  for (const REUNION_CODE of [undefined, "", "  "]) {
    assert.equal((await read({ ...env, REUNION_CODE }, header("x"))).status, 503);
    assert.equal((await file({ ...env, REUNION_CODE }, ballot("Test"), header("x"))).status, 503);
  }
});

test("odd ballots get an answer, not a crash", async () => {
  const { env } = setup();
  for (const body of [{ name: 5 }, { ...ballot("T"), household: 7, note: {}, attendees: "x" }, { name: "T", picks: "yes" }]) {
    const res = await file(env, body, header(WORD));
    assert.ok(res.status === 200 || res.status === 400, String(res.status));
  }
  const broken = new Request(URL_, { method: "POST", headers: header(WORD), body: "{" });
  assert.equal((await call(reunion, broken, env)).status, 400);
  assert.equal((await file(env, { ...ballot("T"), note: "x".repeat(70000) }, header(WORD))).status, 400);
});
