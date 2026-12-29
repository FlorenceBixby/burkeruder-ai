// The real backup Worker, from its own wrangler.toml, on Cloudflare's local runtime: real D1,
// R2 and Durable Object. A plain SQLite accepts files that D1 refuses, so it can't stand in here.

import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { createTestHarness } from "wrangler";
import { columnsQuery, readQuery, sumRows } from "../workers/backup/dump.ts";

process.env.WRANGLER_SEND_METRICS = "false";
const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SCHEMA = readFileSync(join(ROOT, "schema.sql"), "utf8");
const server = createTestHarness({ root: ROOT, workers: [{ configPath: "workers/backup/wrangler.toml" }] });
const dir = mkdtempSync(join(tmpdir(), "backup-d1-"));
let worker, env;

before(async () => {
  await server.listen();
  worker = server.getWorker();
  env = await worker.getEnv();
  for (const sql of SCHEMA.replace(/--.*$/gm, "").split(";").filter((s) => s.trim())) await env.DB.prepare(sql).run();
});
after(async () => {
  await server.close();
  rmSync(dir, { recursive: true, force: true });
});

const status = async () => (await env.BACKUPS.get("status.json"))?.json();
const today = () => `database/${new Date().toISOString().slice(0, 10)}.sql`;
const runNow = () => worker.scheduled({ cron: "30 8 * * *", scheduledTime: new Date() });

// The command in docs/RESTORE.md, against a new, empty local D1. Then the answers to some queries.
function restore(sql, queries) {
  const at = join(dir, "restored"), file = `${at}.sql`, config = `${at}.toml`;
  writeFileSync(file, sql);
  writeFileSync(config, 'name = "restore"\ncompatibility_date = "2024-09-23"\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "restored"\ndatabase_id = "restored"\n');
  const d1 = (...args) => execFileSync(process.execPath, [join(ROOT, "node_modules/wrangler/bin/wrangler.js"), "d1", "execute", "restored", "--local", "--json", "--config", config, "--persist-to", at, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 28 });
  d1("--file", file);
  return JSON.parse(d1("--command", queries.join(";\n"))).map((r) => r.results);
}

const LINES = (n) => Array.from({ length: n }, (_, i) => `line ${i}`).join("\n");
const TEXTS = {
  "60 line breaks": LINES(61),
  "5,000 line breaks": LINES(5001),
  "Windows line breaks": "a\r\nb\rc",
  "a hidden zero": "before\u0000after",
  "only a zero": "\u0000",
  "other invisible characters": "\u0001\t\u001b[0m\u007f\u0085\u2028\u2029\ufeffx",
  quotes: `It's "quoted" '' \`x\` [y] ''';--`,
  "SQL and comments": "'); DROP TABLE bottles; -- /* x",
  "the file's own markers": "x\n-- == rows ==\n-- == after the rows ==\n",
  "words the loading tool edits out": "BEGIN TRANSACTION; one COMMIT; two",
  "the same words again, so there are several": "BEGIN TRANSACTION; COMMIT; BEGIN TRANSACTION; COMMIT;",
  emoji: "🌊👩‍👩‍👧‍👦🇺🇸é",
  "half an emoji": "x\ud83cy",
  "a number stored as text": "007",
  "a big number stored as text": "9007199254740993.0",
  empty: "",
  "the longest log entry in emoji": "🌊".repeat(20_000),
  "text over one statement": "it's\n".repeat(60_000),
  "text over one statement, plain": "x".repeat(300_000),
};

test("the test's own database has D1's limits", async () => {
  await assert.rejects(env.DB.prepare(`SELECT 'a'${"||char(10)||'b'".repeat(60)}`).all(), /too large/);
  await assert.rejects(env.DB.prepare(`SELECT '${"x".repeat(101_000)}'`).all(), /too long/);
});

test("awkward values survive: copied, proven by the Worker, and loaded with the documented command", async () => {
  for (const [id, text] of Object.entries(TEXTS)) await env.DB.prepare("INSERT INTO bottles (id, message, author) VALUES (?, ?, ?)").bind(id, text, null).run();
  await env.DB.batch([
    "CREATE TABLE loose (id INTEGER PRIMARY KEY AUTOINCREMENT, what TEXT, v)",
    ...[
      "NULL", "0", "1", "1.0", "-0.0", "0.1", "1e308", "5e-324", "9e999", "9007199254740993", "9223372036854775807", "-9223372036854775808",
      "'12'", "X''", "X'00FF0A27'", "CAST(X'EDA0BC' AS TEXT)", "CAST(X'FF00' AS TEXT)", "zeroblob(300000)",
    ].map((v) => `INSERT INTO loose (what, v) VALUES ('${v.replace(/'/g, "''")}', ${v})`),
    'CREATE TABLE "odd ""name""; --" ("a b" TEXT, "select" INTEGER, twice INTEGER AS ("select" * 2)) STRICT',
    `INSERT INTO "odd ""name""; --" VALUES ('x', 21)`,
    "CREATE TABLE nothing_here (a, b)",
    // Sorts before the table it points at.
    "CREATE TABLE a_child (parent TEXT REFERENCES bottles (id))",
    "INSERT INTO a_child VALUES ('quotes')",
    "CREATE TABLE keyed (k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID",
    "INSERT INTO keyed VALUES ('z', '1'), ('a', '2')",
    "CREATE INDEX loose_what ON loose (what)",
    "CREATE VIEW short AS SELECT id FROM bottles",
    "CREATE TRIGGER tidy AFTER DELETE ON keyed BEGIN DELETE FROM a_child; DELETE FROM nothing_here; END",
  ].map((sql) => env.DB.prepare(sql)));

  const photo = new Uint8Array(70_000).map((_, i) => i % 251);
  await env.PHOTOS.put("crew/a.png", photo, { httpMetadata: { contentType: "image/png" } });

  await runNow();
  const s = await status();
  assert.equal(s.ok, true, s.problem);
  assert.deepEqual(s.photos, { live: 1, copied: 1 });
  const copy = await env.BACKUPS.get("photos/crew/a.png");
  assert.equal(copy.httpMetadata.contentType, "image/png");
  assert.deepEqual(new Uint8Array(await copy.arrayBuffer()), photo);
  assert.equal(s.database.key, today());
  assert.equal(s.database.counts.bottles, Object.keys(TEXTS).length);
  assert.equal(s.database.counts.nothing_here, 0);
  assert.equal(await env.BACKUPS.head("unchecked.sql"), null);

  const sql = await (await env.BACKUPS.get(today())).text();
  for (const line of sql.split("\n")) assert.ok(Buffer.byteLength(line) < 100_000);
  const names = Object.keys(s.database.counts);
  const reads = await Promise.all(names.map(async (name) => readQuery(name, (await env.DB.prepare(columnsQuery(name)).all()).results.map((c) => c.name))));
  const kinds = "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE '\\_cf%' ESCAPE '\\' AND name NOT LIKE 'sqlite%' ORDER BY name";
  // The last one is read plainly, not through the backup's own reading.
  const queries = [...reads, kinds, "SELECT message FROM bottles WHERE id IN ('a hidden zero', '5,000 line breaks') ORDER BY id"];
  const back = restore(sql, queries);
  for (const [i, name] of names.entries()) {
    assert.deepEqual(await sumRows(back[i]), await sumRows((await env.DB.prepare(reads[i]).all()).results), name);
  }
  assert.deepEqual(back.at(-2), (await env.DB.prepare(kinds).all()).results);
  assert.deepEqual(back.at(-1).map((r) => r.message), [TEXTS["5,000 line breaks"], TEXTS["a hidden zero"]]);
});

test("the check starts empty every time: a second run would trip over anything left behind", async () => {
  await runNow();
  assert.equal((await status()).ok, true);
});

test("a copy D1 won't load is reported, and the last good one stays", async () => {
  const good = await (await env.BACKUPS.get(today())).text();
  const goodStatus = await status();
  // A table with the name the file uses for its own helper: it can't be loaded twice.
  await env.DB.prepare("CREATE TABLE restore_parts (mine)").run();
  await runNow().catch(() => {});
  const s = await status();
  assert.equal(s.ok, false);
  assert.match(s.problem, /doesn't load back: .*restore_parts/);
  assert.equal(s.lastSuccessAt, goodStatus.lastSuccessAt);
  assert.equal(await (await env.BACKUPS.get(today())).text(), good);
  assert.ok(await env.BACKUPS.head("urgent.json"));
  await env.DB.prepare("DROP TABLE restore_parts").run();
  await runNow();
  assert.equal((await status()).ok, true);
  assert.equal(await env.BACKUPS.head("urgent.json"), null);
});
