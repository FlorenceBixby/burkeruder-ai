// Proves a stored copy by using it: loads the file into an empty database inside this Worker
// (the same engine as D1, with the same limits), reads every row back, and then undoes it all,
// so nothing is kept here. runBackup() compares the answer with what the live database held.

import { SCHEMA_QUERY, columnsQuery, pieces, readQuery, sha256, sumRows, type Dump, type SchemaItem, type TableSum } from "./dump.ts";

/** The part of a database the check needs; the tests pass their own. */
export type Exec = (sql: string) => { toArray(): Record<string, unknown>[] };

export interface Loaded {
  sha256: string;
  schema: SchemaItem[];
  tables: Record<string, TableSum>;
}

/** Loads a copy and reads it all back. Run it inside a transaction that is undone. */
export function loadCopy(sql: string, names: string[], exec: Exec) {
  for (const piece of pieces(sql)) exec(piece).toArray();
  if (exec("PRAGMA foreign_key_check").toArray().length) throw new Error("rows point at rows that aren't there");
  const schema = exec(SCHEMA_QUERY).toArray() as unknown as SchemaItem[];
  const rows = names.map((name) => {
    const columns = exec(columnsQuery(name)).toArray().map((c) => String(c.name));
    return exec(readQuery(name, columns)).toArray();
  });
  return { schema, rows };
}

/** Why a loaded copy isn't the database it was made from, or null when it is. */
export function difference(dump: Dump, loaded: Loaded): string | null {
  if (loaded.sha256 !== dump.sha256) return "the stored file isn't the one that was written";
  const missing = dump.schema.find((a) => !loaded.schema.some((b) => a.type === b.type && a.name === b.name && a.sql === b.sql));
  if (missing) return `the ${missing.type} ${missing.name} came back different`;
  for (const [name, sum] of Object.entries(dump.tables)) {
    const back = loaded.tables[name];
    if (back?.rows !== sum.rows) return `${name} came back with ${back?.rows ?? "no"} rows, expected ${sum.rows}`;
    if (back.sha256 !== sum.sha256) return `rows in ${name} came back different`;
  }
  return null;
}

export class LoadCheck {
  ctx: DurableObjectState;
  env: { BACKUPS: R2Bucket };
  constructor(ctx: DurableObjectState, env: { BACKUPS: R2Bucket }) {
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(request: Request): Promise<Response> {
    const { key, names } = await request.json<{ key: string; names: string[] }>();
    try {
      const file = await this.env.BACKUPS.get(key);
      if (!file) throw new Error("the stored file is missing");
      const sql = await file.text();
      const { storage } = this.ctx;
      const undo = new Error("undo");
      let found: ReturnType<typeof loadCopy> | undefined;
      try {
        storage.transactionSync(() => {
          found = loadCopy(sql, names, (s) => storage.sql.exec(s));
          throw undo;
        });
      } catch (e) {
        if (e !== undo) throw e;
      }
      const tables: Loaded["tables"] = {};
      for (const [i, name] of names.entries()) tables[name] = await sumRows(found!.rows[i]);
      return Response.json({ sha256: await sha256(sql), schema: found!.schema, tables } satisfies Loaded);
    } catch (e) {
      return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 });
    }
  }
}
