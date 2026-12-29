import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { dumpDatabase, expiredCopies, sqlValue } from "../workers/backup/dump.ts";
import { LoadCheck, runBackup } from "../workers/backup/index.ts";

// The backup's bookkeeping, against stand-ins. tests/backup-d1.test.mjs runs the real Worker.

const SCHEMA = readFileSync(new URL("../schema.sql", import.meta.url), "utf8");
const DAY = 86_400_000;
const NIGHT = new Date("2027-01-10T08:30:00Z");

function d1(raw) {
  const make = (sql) => ({ sql, all: async () => ({ results: raw.prepare(sql).all() }) });
  return { prepare: make, batch: async (list) => list.map((s) => ({ results: raw.prepare(s.sql).all() })) };
}

function bucket(files = {}) {
  const store = new Map(Object.entries(files).map(([k, v]) => [k, { body: v, httpMetadata: { contentType: "image/png" } }]));
  const size = (v) => new TextEncoder().encode(v).length;
  return {
    store,
    put: async (key, body, opts) => { store.set(key, { body, httpMetadata: opts?.httpMetadata }); },
    head: async (key) => (store.has(key) ? { size: size(store.get(key).body) } : null),
    get: async (key) => (store.has(key) ? { ...store.get(key), size: size(store.get(key).body), text: async () => store.get(key).body, json: async () => JSON.parse(store.get(key).body) } : null),
    delete: async (keys) => { for (const k of [keys].flat()) store.delete(k); },
    // Two at a time, so paging is exercised.
    list: async ({ prefix = "", cursor = "0" }) => {
      const all = [...store.keys()].filter((k) => k.startsWith(prefix)).sort();
      const end = Number(cursor) + 2;
      return { objects: all.slice(Number(cursor), end).map((key) => ({ key, size: size(store.get(key).body) })), truncated: end < all.length, cursor: String(end) };
    },
  };
}

// The Worker's own check, on an empty SQLite.
function checker(env) {
  const raw = new DatabaseSync(":memory:");
  const storage = {
    transactionSync: (fn) => { raw.exec("BEGIN"); try { fn(); } finally { raw.exec("ROLLBACK"); } },
    sql: { exec: (sql) => ({ toArray: () => (/^(SELECT|PRAGMA)/.test(sql) ? raw.prepare(sql).all() : (raw.exec(sql), [])) }) },
  };
  const object = new LoadCheck({ storage }, env);
  return { idFromName: () => "check", get: () => ({ fetch: (url, init) => object.fetch(new Request(url, init)) }) };
}

function setup(photos = { "crew/a.png": "AAA", "crew/b.png": "BB", "crew/c.png": "C" }) {
  const raw = new DatabaseSync(":memory:");
  raw.exec(SCHEMA);
  raw.prepare("INSERT INTO bottles (id, message, author) VALUES (?, ?, ?)").run("b1", "It's a \"note\"\r\nwith lines 🌊; DROP TABLE bottles;--", null);
  raw.prepare("INSERT INTO log_entries (id, day, title, body) VALUES (?, ?, ?, ?)").run("l1", 3, "", "x'||''||'y");
  const env = { DB: d1(raw), PHOTOS: bucket(photos), BACKUPS: bucket() };
  env.CHECK = checker(env);
  const saved = (key) => env.BACKUPS.store.get(key)?.body;
  return { raw, env, saved };
}
async function hush(fn) {
  const { log, error } = console;
  console.log = console.error = () => {};
  try { return await fn(); } finally { Object.assign(console, { log, error }); }
}
const run = (env, now) => hush(() => runBackup(env, now));
const contents = (db) => {
  const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
  return Object.fromEntries(names.map((n) => [n, db.prepare(`SELECT * FROM "${n}" ORDER BY 1, 2`).all()]));
};

test("a copy loads into an empty database with every row the same", async () => {
  const { raw, env, saved } = setup();
  raw.exec("CREATE TABLE extra (id INTEGER PRIMARY KEY AUTOINCREMENT, b BLOB, r REAL); CREATE INDEX extra_r ON extra (r)");
  raw.prepare("INSERT INTO extra (b, r) VALUES (?, ?)").run(new Uint8Array([0, 255]), 1.5);
  const status = await run(env, NIGHT);
  const fresh = new DatabaseSync(":memory:");
  fresh.exec(saved("database/2027-01-10.sql"));
  assert.deepEqual(contents(fresh), contents(raw));
  assert.equal(fresh.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'extra_r'").get().n, 1);
  assert.equal(status.database.counts.bottles, 1);
  assert.equal(JSON.parse(saved("status.json")).ok, true);
});

test("values are written so that every statement is one plain line", () => {
  const hex = (s) => Buffer.from(s).toString("hex").toUpperCase();
  for (const [read, sql] of [
    ["n", "NULL"], ["i9007199254740993", "9007199254740993"], ["r1.0", "1.0"], ["b01AB", "X'01AB'"], ["t", "''"],
    ["t" + hex("It's 🌊"), "'It''s 🌊'"], ["t" + hex("007"), "'007'"],
    ["t" + hex("a\nb"), "CAST(X'610A62' AS TEXT)"], ["t610062", "CAST(X'610062' AS TEXT)"], ["tEDA0BC", "CAST(X'EDA0BC' AS TEXT)"],
    ["t" + hex("a BEGIN TRANSACTION"), `CAST(X'${hex("a BEGIN TRANSACTION")}' AS TEXT)`], ["t" + hex("COMMIT;"), `CAST(X'${hex("COMMIT;")}' AS TEXT)`],
    ["t" + hex("commit to it"), "'commit to it'"],
  ]) assert.equal(sqlValue(read), sql);
  assert.throws(() => sqlValue("?"));
});

test("a copy that wasn't proven is never reported as good, and doesn't replace one that was", async () => {
  const answers = {
    "can't load": () => Response.json({ error: "near \"x\": syntax error" }, { status: 500 }),
    "a row short": async (real) => { const a = await (await real()).json(); a.tables.bottles.rows = 0; return Response.json(a); },
    "a value off": async (real) => { const a = await (await real()).json(); a.tables.bottles.sha256 = "0"; return Response.json(a); },
    "an index short": async (real) => { const a = await (await real()).json(); a.schema.pop(); return Response.json(a); },
    "another file": async (real) => { const a = await (await real()).json(); a.sha256 = "0"; return Response.json(a); },
    "no answer": () => { throw new Error("the check is away"); },
    "nonsense": () => new Response("<html>"),
  };
  for (const [name, answer] of Object.entries(answers)) {
    const { env, saved } = setup();
    await run(env, NIGHT);
    const good = saved("database/2027-01-10.sql"), real = env.CHECK.get();
    env.CHECK.get = () => ({ fetch: (u, init) => answer(() => real.fetch(u, init)) });
    await assert.rejects(run(env, new Date(+NIGHT + 3_600_000)), /database: /, name);
    const status = JSON.parse(saved("status.json"));
    assert.deepEqual([status.ok, status.lastSuccessAt, status.database.checkedAt], [false, NIGHT.toISOString(), NIGHT.toISOString()], name);
    assert.equal(saved("database/2027-01-10.sql"), good, name);
    assert.ok(saved("unchecked.sql"), "kept for a look");
    assert.ok(saved("urgent.json"));
  }
});

test("a run that is cut off halfway doesn't leave last night's ok standing", async () => {
  const { env, saved } = setup();
  await run(env, NIGHT);
  assert.equal(JSON.parse(saved("status.json")).ok, true);
  let asked;
  const reached = new Promise((r) => { asked = r; });
  env.CHECK.get = () => ({ fetch: () => { asked(); return new Promise(() => {}); } });
  runBackup(env, new Date(+NIGHT + DAY));
  await reached;
  const status = JSON.parse(saved("status.json"));
  assert.deepEqual([status.ok, status.lastSuccessAt], [false, NIGHT.toISOString()]);
  assert.match(status.problem, /stopped before the end/);
});

test("an empty or oversized database is refused", async () => {
  await assert.rejects(dumpDatabase(d1(new DatabaseSync(":memory:")), NIGHT), /no tables/);
  await assert.rejects(dumpDatabase(d1(setup().raw), NIGHT, 20), /over 20 bytes/);
});

test("a name the loading tool would edit fails the run, and says which", async () => {
  for (const [make, said] of [
    ['CREATE TABLE "BEGIN TRANSACTION;" (a)', /the table BEGIN TRANSACTION; has/],
    ['CREATE TABLE fine (a, "COMMIT;" TEXT)', /the table fine has/],
    ["CREATE VIEW odd AS SELECT 'BEGIN TRANSACTION' AS x", /the view odd has/],
  ]) {
    const { raw, env, saved } = setup();
    raw.exec(make);
    await assert.rejects(run(env, NIGHT), said);
    assert.match(JSON.parse(saved("status.json")).problem, /BEGIN TRANSACTION or COMMIT in its name or definition/);
    assert.equal(saved("database/2027-01-10.sql"), undefined);
  }
});

test("photos are copied once, with their type", async () => {
  const { env, saved } = setup();
  assert.deepEqual((await run(env, NIGHT)).photos, { live: 3, copied: 3 });
  assert.equal(saved("photos/crew/a.png"), "AAA");
  assert.equal(env.BACKUPS.store.get("photos/crew/a.png").httpMetadata.contentType, "image/png");
  assert.deepEqual((await run(env, new Date(+NIGHT + DAY))).photos, { live: 3, copied: 0 });
});

test("a removed photo's copy stays 30 days and then goes; one that comes back stays", async () => {
  const { env } = setup();
  await run(env, NIGHT);
  env.PHOTOS.store.delete("crew/a.png");
  for (let d = 1; d <= 31; d++) await run(env, new Date(+NIGHT + d * DAY));
  assert.ok(env.BACKUPS.store.has("photos/crew/a.png"));
  await run(env, new Date(+NIGHT + 32 * DAY));
  assert.ok(!env.BACKUPS.store.has("photos/crew/a.png"));
  assert.ok(env.BACKUPS.store.has("photos/crew/b.png"));

  env.PHOTOS.store.delete("crew/b.png");
  await run(env, new Date(+NIGHT + 33 * DAY));
  await env.PHOTOS.put("crew/b.png", "BB");
  const status = await run(env, new Date(+NIGHT + 34 * DAY));
  assert.deepEqual(status.photosGone, {});
});

test("database copies are kept 30 days, and the newest 7 whatever their age", () => {
  const key = (daysAgo) => `database/${new Date(+NIGHT - daysAgo * DAY).toISOString().slice(0, 10)}.sql`;
  const keys = Array.from({ length: 40 }, (_, i) => key(i));
  assert.deepEqual(expiredCopies([...keys, "database/notes.txt"], NIGHT, 30, 7), keys.slice(31).sort());
  assert.deepEqual(expiredCopies(keys.slice(33), NIGHT, 30, 7), []);
});

test("when one half fails the other still runs, and the urgent note appears until it is fixed", async () => {
  const { env, saved } = setup();
  await run(env, NIGHT);
  const { list } = env.PHOTOS;
  env.PHOTOS.list = async () => { throw new Error("bucket is away"); };
  await assert.rejects(run(env, new Date(+NIGHT + DAY)), /photos: bucket is away/);
  assert.ok(saved("database/2027-01-11.sql"));
  const status = JSON.parse(saved("status.json"));
  assert.deepEqual([status.ok, status.lastSuccessAt], [false, NIGHT.toISOString()]);
  const urgent = JSON.parse(saved("urgent.json"));
  assert.match(urgent.subject, /^URGENT/);
  assert.deepEqual(Object.keys(urgent), ["subject", "broke", "needed"]);

  env.PHOTOS.list = list;
  await run(env, new Date(+NIGHT + 2 * DAY));
  assert.equal(saved("urgent.json"), undefined);
  assert.equal(JSON.parse(saved("status.json")).problem, undefined);
});

test("a copy that arrives short is a failure, and nothing old is deleted", async () => {
  const { env } = setup();
  await env.BACKUPS.put("database/2020-01-01.sql", "old");
  for (let i = 1; i <= 8; i++) await env.BACKUPS.put(`database/2026-12-0${i}.sql`, "old");
  const { head } = env.BACKUPS;
  env.BACKUPS.head = async (k) => (k.startsWith("database/") ? { size: 1 } : head(k));
  await assert.rejects(run(env, NIGHT), /expected \d+ bytes/);
  assert.ok(env.BACKUPS.store.has("database/2020-01-01.sql"));
});

test("a broken bucket still ends in a failed run", async () => {
  const { env } = setup();
  for (const m of ["put", "get", "head", "list", "delete"]) env.BACKUPS[m] = async () => { throw new Error("away"); };
  await assert.rejects(run(env, NIGHT), /Last good copy: none yet/);
});
