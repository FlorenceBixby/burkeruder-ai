// The database as a SQL file, and which old copies may go. Nothing here needs Cloudflare
// to run, so the check (check.ts) and the tests use the same code.

/** Rows in one table, and a fingerprint of everything in them. */
export interface TableSum {
  rows: number;
  sha256: string;
}

export interface SchemaItem {
  type: string;
  name: string;
  sql: string;
}

export interface Dump {
  sql: string;
  bytes: number;
  sha256: string;
  schema: SchemaItem[];
  tables: Record<string, TableSum>;
}

// Kept well under what a Worker can hold in memory.
const MAX_BYTES = 10 * 1024 * 1024;
// D1 refuses a statement over 100,000 bytes.
const MAX_STATEMENT = 90_000;
const PART_BYTES = 40_000;
// A helper table in the file, only there when a row is too long for one statement.
const PARTS = "restore_parts";

// The file has these sections, so it can be loaded a piece at a time (see pieces()).
const ROWS = "-- == rows ==";
const AFTER = "-- == after the rows ==";

// `wrangler d1 execute --local --file` takes these words out of a file, wherever they stand.
const EDITED_OUT = /BEGIN TRANSACTION|COMMIT/;

const encoder = new TextEncoder();
const byteLength = (s: string) => encoder.encode(s).length;
const ident = (name: string) => `"${name.replace(/"/g, '""')}"`;

export async function sha256(text: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(text)));
  return Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("");
}

export const SCHEMA_QUERY =
  "SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' ORDER BY name";

export const columnsQuery = (table: string) => `PRAGMA table_info(${ident(table)})`;

/**
 * Reads a table with each value written out by the database: a letter for its type, then the
 * value. JavaScript would round large integers and lose the difference between 1 and 1.0.
 */
export function readQuery(table: string, columns: string[]): string {
  const values = columns.map(ident).map((c, i) =>
    `CASE typeof(${c}) WHEN 'null' THEN 'n' WHEN 'integer' THEN 'i'||${c} WHEN 'real' THEN 'r'||quote(${c}) WHEN 'blob' THEN 'b'||hex(${c}) ELSE 't'||hex(${c}) END AS c${i}`);
  return `SELECT ${values.join(", ")} FROM ${ident(table)}`;
}

/** What readQuery() found, whatever order the rows came in. */
export async function sumRows(rows: Record<string, unknown>[]): Promise<TableSum> {
  return { rows: rows.length, sha256: await sha256(rows.map((r) => JSON.stringify(Object.values(r))).sort().join("\n")) };
}

/** One value from readQuery() as SQL. */
export function sqlValue(read: string): string {
  const value = read.slice(1);
  switch (read[0]) {
    case "n": return "NULL";
    case "i": case "r": return value;
    case "b": return `X'${value}'`;
    case "t": {
      const bytes = Uint8Array.from(value.match(/../g) ?? [], (h) => parseInt(h, 16));
      let text: string | undefined;
      try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); } catch { /* not valid text: hex below */ }
      // Anything with a line break, a zero or another invisible character goes in as hex, so
      // every statement is one line and nothing depends on how a tool reads the file.
      if (text !== undefined && !/[\p{Cc}\p{Zl}\p{Zp}\ufeff]/u.test(text) && !EDITED_OUT.test(text)) return `'${text.replace(/'/g, "''")}'`;
      return `CAST(X'${value}' AS TEXT)`;
    }
  }
  throw new Error("the database gave a value in an unknown form");
}

/** The lines that put one row back. More than one only when a value is very long. */
function insertLines(table: string, columns: string[], read: string[]): string[] {
  const values = read.map(sqlValue);
  const lines: string[] = [];
  const moved = new Set<number>();
  for (;;) {
    const line = `INSERT INTO ${ident(table)} (${columns.map(ident).join(",")}) VALUES (${values.join(",")});`;
    if (byteLength(line) <= MAX_STATEMENT) {
      return moved.size ? [...lines, line, `DELETE FROM ${PARTS};`] : [line];
    }
    const [longest] = values.map((_, i) => i).filter((i) => !moved.has(i) && /^[tb]/.test(read[i])).sort((a, b) => values[b].length - values[a].length);
    if (longest === undefined) throw new Error("a row is too long to write");
    moved.add(longest);
    lines.push(`INSERT INTO ${PARTS} (k, v) VALUES (${longest}, X'');`);
    for (let hex = read[longest].slice(1); hex; hex = hex.slice(PART_BYTES * 2)) {
      lines.push(`UPDATE ${PARTS} SET v = CAST(v || X'${hex.slice(0, PART_BYTES * 2)}' AS BLOB) WHERE k = ${longest};`);
    }
    values[longest] = `(SELECT ${read[longest][0] === "t" ? "CAST(v AS TEXT)" : "v"} FROM ${PARTS} WHERE k = ${longest})`;
  }
}

/** Tables, then rows, then indexes. All rows are read in one batch, so it is one moment in time. */
export async function dumpDatabase(db: D1Database, now: Date, maxBytes = MAX_BYTES): Promise<Dump> {
  const { results: schema } = await db.prepare(SCHEMA_QUERY).all<SchemaItem>();
  const names = schema.filter((s) => s.type === "table").map((s) => s.name);
  if (names.length === 0) throw new Error("the database has no tables, so there is nothing to copy");
  // Values can go in as hex; names can't.
  const edited = schema.find((s) => EDITED_OUT.test(s.sql));
  if (edited) throw new Error(`the ${edited.type} ${edited.name} has BEGIN TRANSACTION or COMMIT in its name or definition, and the loading tool would edit that out: rename it`);

  const columns = (await db.batch<{ name: string }>(names.map((n) => db.prepare(columnsQuery(n))))).map((r) => r.results.map((c) => c.name));
  const found = await db.batch<Record<string, string>>(names.map((n, i) => db.prepare(readQuery(n, columns[i]))));

  const tables: Dump["tables"] = {};
  const rows: string[] = [];
  let size = 0;
  for (const [i, name] of names.entries()) {
    tables[name] = await sumRows(found[i].results);
    for (const row of found[i].results) {
      for (const line of insertLines(name, columns[i], Object.values(row))) {
        size += line.length;
        if (size > maxBytes) throw new Error(`the copy is over ${maxBytes} bytes; switch to D1's own export`);
        rows.push(line);
      }
    }
  }

  const parts = rows.some((line) => line.startsWith(`INSERT INTO ${PARTS} `));
  const sql = [
    "-- burkeruder.ai database copy. How to use it: docs/RESTORE.md",
    `-- made ${now.toISOString()}`,
    `-- rows: ${names.map((n) => `${n}=${tables[n].rows}`).join(" ")}`,
    "PRAGMA defer_foreign_keys = TRUE;",
    ...schema.filter((s) => s.type === "table").map((s) => `${s.sql};`),
    ...(parts ? [`CREATE TABLE ${PARTS} (k INTEGER PRIMARY KEY, v BLOB);`] : []),
    ROWS,
    ...rows,
    AFTER,
    ...(parts ? [`DROP TABLE ${PARTS};`] : []),
    ...schema.filter((s) => s.type !== "table").map((s) => `${s.sql};`),
    // Tools refuse a file that ends in a comment.
    "SELECT 'loaded' AS copy;",
  ].join("\n") + "\n";
  return { sql, bytes: byteLength(sql), sha256: await sha256(sql), schema, tables };
}

/** A stored copy in pieces the database accepts: the tables, each row's lines, then the rest. */
export function pieces(sql: string): string[] {
  const rows = sql.indexOf(`\n${ROWS}\n`), after = sql.lastIndexOf(`\n${AFTER}\n`);
  if (rows < 0 || after < rows) throw new Error("the copy is cut short");
  return [sql.slice(0, rows), ...sql.slice(rows + ROWS.length + 2, after).split("\n"), sql.slice(after + 1)].filter(Boolean);
}

export const DATABASE_PREFIX = "database/";
export const databaseKey = (d: Date) => `${DATABASE_PREFIX}${d.toISOString().slice(0, 10)}.sql`;

/** Copies older than `days`. The newest `keep` always stay, whatever the clock says. */
export function expiredCopies(keys: string[], now: Date, days: number, keep: number): string[] {
  const cutoff = databaseKey(new Date(now.getTime() - days * 86_400_000));
  return keys.filter((k) => /^database\/\d{4}-\d{2}-\d{2}\.sql$/.test(k)).sort().reverse().slice(keep).filter((k) => k < cutoff).sort();
}
