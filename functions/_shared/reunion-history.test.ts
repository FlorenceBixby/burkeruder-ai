import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { call, fakeD1 } from "./fake-d1.ts";
import { onRequest as reunion } from "../api/reunion.ts";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const SCHEMA = read("../../schema.sql");
const MIGRATION = read("../../reunion-site/migration-002-ballot-history.sql");

function setup() {
  const { d1, raw } = fakeD1(SCHEMA);
  const env = { DB: d1, REUNION_CODE: "word", ADMIN_TOKEN: "t" };
  const file = async (name: string, day: string, extra: object = {}) => {
    const res = await call(reunion, new Request("https://burkeruder.ai/api/reunion", {
      method: "POST", headers: { "X-Reunion-Word": "word", "Content-Type": "application/json" },
      body: JSON.stringify({ name, attendees: [name], picks: { [day]: "yes" }, ...extra }),
    }), env);
    assert.equal(res.status, 200);
    return (await res.json()) as { id: string; amended: boolean };
  };
  const history = () => raw.prepare("SELECT ballot_id, name, picks, note FROM reunion_rsvp_history ORDER BY history_id").all().map((r) => ({ ...(r as object) }));
  const current = () => raw.prepare("SELECT name, picks FROM reunion_rsvps").all().map((r) => ({ ...(r as object) }));
  return { raw, file, history, current };
}

test("each change keeps the version before it; filing the same thing again keeps nothing", async () => {
  const { file, history, current } = setup();
  const { id } = await file("Test", "2027-06-01", { note: "first" });
  assert.deepEqual(history(), []);
  await file("Test", "2027-06-02", { ballotId: id });
  await file("Test", "2027-06-02", { ballotId: id });
  await file("Renamed", "2027-06-02", { ballotId: id });
  assert.deepEqual(history(), [
    { ballot_id: id, name: "Test", picks: '{"2027-06-01":"yes"}', note: "first" },
    { ballot_id: id, name: "Test", picks: '{"2027-06-02":"yes"}', note: null },
  ]);
  assert.deepEqual(current(), [{ name: "Renamed", picks: '{"2027-06-02":"yes"}' }]);
});

test("ballots filed before names were collected keep their old version too", async () => {
  const { raw, file, history } = setup();
  raw.exec("INSERT INTO reunion_rsvps (id, name_key, name, party_size, picks) VALUES ('old', 'test|', 'Test', 3, '{}')");
  await file("Test", "2027-06-03");
  assert.equal(history().length, 1);
});

test("ballots are saved without the history table, or when history can't be written", async () => {
  for (const change of ["DROP TABLE reunion_rsvp_history", "DROP TABLE reunion_rsvp_history; CREATE TABLE reunion_rsvp_history (x)"]) {
    const { raw, file, current } = setup();
    raw.exec(change);
    const quiet = console.error;
    console.error = () => {};
    try {
      const { id } = await file("Test", "2027-06-01");
      await file("Test", "2027-06-02", { ballotId: id });
    } finally {
      console.error = quiet;
    }
    assert.deepEqual(current(), [{ name: "Test", picks: '{"2027-06-02":"yes"}' }]);
  }
});

test("the migration makes the same table as schema.sql, can run twice, and leaves ballots alone", () => {
  const columns = (raw: { prepare(sql: string): { all(): unknown[] } }) => raw.prepare("PRAGMA table_info(reunion_rsvp_history)").all();
  const fresh = fakeD1(SCHEMA).raw;
  const { raw } = fakeD1(SCHEMA);
  raw.exec("DROP TABLE reunion_rsvp_history");
  raw.exec("INSERT INTO reunion_rsvps (id, name_key, name, picks) VALUES ('a', 'a|', 'A', '{}')");
  raw.exec(MIGRATION);
  raw.exec(MIGRATION);
  assert.deepEqual(columns(raw), columns(fresh));
  assert.equal((raw.prepare("SELECT COUNT(*) AS n FROM reunion_rsvps").get() as { n: number }).n, 1);
});
