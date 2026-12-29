import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { call, fakeD1 } from "./fake-d1.ts";
import { onRequest as reunion } from "../api/reunion.ts";

const SCHEMA = readFileSync(new URL("../../schema.sql", import.meta.url), "utf8");
const URL_ = "https://burkeruder.ai/api/reunion";
const WORD = "Testword";

type Ballot = { id: string; name: string; household: string | null; party_size: number; picks: Record<string, string>; note: string | null; attendees: string[] };

function setup(over: object = {}) {
  const { d1, raw } = fakeD1(SCHEMA);
  const env = { DB: d1, REUNION_CODE: WORD, ADMIN_TOKEN: "test-admin-token", ...over };
  const read = (word: string | null = WORD, headers: Record<string, string> = {}) =>
    call(reunion, new Request(word === null ? URL_ : `${URL_}?code=${encodeURIComponent(word)}`, { headers }), env);
  const file = (body: object | string) =>
    call(reunion, new Request(URL_, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }), env);
  const ballots = async () => ((await (await read()).json()) as { ballots: Ballot[] }).ballots;
  const filed = async (body: object) => {
    const res = await file({ code: WORD, picks: { "2027-06-15": "yes" }, ...body });
    assert.equal(res.status, 200);
    return (await res.json()) as { id: string; amended: boolean };
  };
  return { raw, read, file, filed, ballots };
}

test("the board opens with the word, in any case and with stray spaces, or the admin token", async () => {
  const { read } = setup();
  for (const word of [WORD, "testword", " TESTWORD "]) assert.equal((await read(word)).status, 200, word);
  assert.equal((await read(null, { Authorization: "Bearer test-admin-token" })).status, 200);
});

test("without the right word nothing is shown or saved", async () => {
  const { read, file, raw } = setup();
  for (const word of [null, "", "nope", "Testword2"]) {
    const res = await read(word);
    assert.equal(res.status, 401);
    assert.deepEqual(Object.keys((await res.json()) as object), ["error"]);
  }
  for (const code of [undefined, "", "nope"]) {
    assert.equal((await file({ code, name: "Test", picks: { "2027-06-15": "yes" } })).status, 401);
  }
  assert.equal((raw.prepare("SELECT COUNT(*) AS n FROM reunion_rsvps").get() as { n: number }).n, 0);
});

test("with no word set up, the poll says so and stays closed", async () => {
  for (const REUNION_CODE of [undefined, "", "   "]) {
    const { read, file } = setup({ REUNION_CODE });
    for (const res of [await read(""), await read("undefined"), await file({ code: "", name: "Test" })]) {
      assert.equal(res.status, 503);
      assert.equal(((await res.json()) as { code: string }).code, "not_configured");
    }
  }
});

test("a ballot comes back as it was filed", async () => {
  const { filed, ballots } = setup();
  const { id, amended } = await filed({
    name: " Test One ", household: "Tests", attendees: ["Test One", "Test Two", "test two", ""], note: "Hi",
    picks: { "2027-06-15": "yes", "2027-06-16": "maybe", "not a date": "yes", "2027-06-17": "perhaps" },
  });
  assert.equal(amended, false);
  const [b] = await ballots();
  assert.deepEqual(
    { id: b.id, name: b.name, household: b.household, party_size: b.party_size, picks: b.picks, note: b.note, attendees: b.attendees },
    { id, name: "Test One", household: "Tests", party_size: 2, picks: { "2027-06-15": "yes", "2027-06-16": "maybe" }, note: "Hi", attendees: ["Test One", "Test Two"] },
  );
});

test("filing again under the same name and household amends the same ballot", async () => {
  const { filed, ballots } = setup();
  const first = await filed({ name: "Test", household: "Home" });
  const again = await filed({ name: "TEST", household: "home", picks: { "2027-07-01": "yes" } });
  assert.deepEqual(again.amended, true);
  assert.equal(again.id, first.id);
  assert.deepEqual((await ballots()).map((b) => b.picks), [{ "2027-07-01": "yes" }]);
});

test("the same name in another household is another ballot", async () => {
  const { filed, ballots } = setup();
  await filed({ name: "Test", household: "Home" });
  await filed({ name: "Test", household: "Away" });
  assert.equal((await ballots()).length, 2);
});

test("a ballot keeps its id through a change of name or household", async () => {
  const { filed, ballots } = setup();
  const { id } = await filed({ name: "Test", household: "Home" });
  const renamed = await filed({ name: "Tess", household: "Elsewhere", ballotId: id });
  assert.deepEqual(renamed, { ...renamed, id, amended: true });
  const all = await ballots();
  assert.equal(all.length, 1);
  assert.equal(all[0].name, "Tess");
});

test("an id that isn't known files a new ballot", async () => {
  const { filed, ballots } = setup();
  for (const ballotId of ["missing", "x'; --", 5]) await filed({ name: `Test ${ballotId}`, ballotId });
  assert.equal((await ballots()).length, 3);
});

test("a ballot needs a name and at least one day, and long text is held to size", async () => {
  const { file, filed, ballots } = setup();
  const day = { "2027-06-15": "yes" };
  for (const body of [{ picks: day }, { name: "  ", picks: day }, { name: "x".repeat(61), picks: day }, { name: "Test" }, { name: "Test", picks: { bad: "yes" } }]) {
    assert.equal((await file({ code: WORD, ...body })).status, 400);
  }
  assert.equal((await file("{")).status, 400);
  await filed({ name: "Test", household: "h".repeat(90), note: "n".repeat(900), attendees: Array.from({ length: 60 }, (_, i) => `Person ${i}`) });
  const [b] = await ballots();
  assert.equal(b.household?.length, 60);
  assert.equal(b.note?.length, 280);
  assert.ok(b.attendees.length <= 31);
});

test("older ballots without a list of names, or with unreadable data, still show", async () => {
  const { raw, ballots } = setup();
  raw.exec("INSERT INTO reunion_rsvps (id, name_key, name, party_size, picks, attendees) VALUES ('a', 'a|', 'A', 3, '{\"2027-06-15\":\"yes\"}', NULL), ('b', 'b|', 'B', 1, 'oops', 'oops')");
  assert.deepEqual((await ballots()).map((b) => [b.attendees, b.picks]), [[["A"], { "2027-06-15": "yes" }], [["B"], {}]]);
});
