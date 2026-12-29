// The database as a SQL file, and which old copies may go. Nothing here needs Cloudflare
// to run, so the tests use it against a real SQLite.

export interface Dump {
  sql: string;
  bytes: number;
  /** Rows per table, as copied. */
  counts: Record<string, number>;
}

const MAX_BYTES = 30 * 1024 * 1024;

/** One value as SQL. Refuses anything it can't write exactly. */
export function sqlValue(v: unknown): string {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new Error(`can't copy the number ${v}`);
    return String(v);
  }
  if (typeof v === "bigint") return v.toString();
  if (typeof v === "string") {
    // Line breaks become char() calls, so every statement stays on one line.
    return `'${v.replace(/'/g, "''").replace(/\r/g, "'||char(13)||'").replace(/\n/g, "'||char(10)||'")}'`;
  }
  // D1 returns blobs as arrays of byte values; other runtimes give typed arrays.
  const bytes = Array.isArray(v) ? (v as number[]) : v instanceof ArrayBuffer ? new Uint8Array(v) : ArrayBuffer.isView(v) ? new Uint8Array(v.buffer, v.byteOffset, v.byteLength) : null;
  if (bytes) return `X'${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}'`;
  throw new Error(`can't copy a value of type ${typeof v}`);
}

const ident = (name: string) => `"${name.replace(/"/g, '""')}"`;

/** Tables, then rows, then indexes. All rows are read in one batch, so it is one moment in time. */
export async function dumpDatabase(db: D1Database, now: Date, maxBytes = MAX_BYTES): Promise<Dump> {
  const { results: schema } = await db
    .prepare("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' ORDER BY name")
    .all<{ type: string; name: string; sql: string }>();
  const tables = schema.filter((s) => s.type === "table");
  if (tables.length === 0) throw new Error("the database has no tables, so there is nothing to copy");

  const rows = await db.batch<Record<string, unknown>>(tables.map((t) => db.prepare(`SELECT * FROM ${ident(t.name)}`)));
  const counts: Record<string, number> = {};
  const out = ["-- burkeruder.ai database copy. How to use it: docs/RESTORE.md", `-- made ${now.toISOString()}`];
  for (const t of tables) out.push(`${t.sql};`);

  let size = 0;
  tables.forEach((t, i) => {
    const found = rows[i].results;
    counts[t.name] = found.length;
    for (const row of found) {
      const cols = Object.keys(row);
      const line = `INSERT INTO ${ident(t.name)} (${cols.map(ident).join(",")}) VALUES (${cols.map((c) => sqlValue(row[c])).join(",")});`;
      size += line.length;
      if (size > maxBytes) throw new Error(`the copy is over ${maxBytes} bytes; switch to D1's own export`);
      out.push(line);
    }
  });
  for (const s of schema) if (s.type !== "table") out.push(`${s.sql};`);
  out.push(`-- rows: ${Object.entries(counts).map(([name, n]) => `${name}=${n}`).join(" ")}`);

  const sql = out.join("\n") + "\n";
  return { sql, bytes: new TextEncoder().encode(sql).length, counts };
}

export const DATABASE_PREFIX = "database/";
export const databaseKey = (d: Date) => `${DATABASE_PREFIX}${d.toISOString().slice(0, 10)}.sql`;

/** Copies older than `days`. The newest `keep` always stay, whatever the clock says. */
export function expiredCopies(keys: string[], now: Date, days: number, keep: number): string[] {
  const cutoff = databaseKey(new Date(now.getTime() - days * 86_400_000));
  return keys.filter((k) => /^database\/\d{4}-\d{2}-\d{2}\.sql$/.test(k)).sort().reverse().slice(keep).filter((k) => k < cutoff).sort();
}
