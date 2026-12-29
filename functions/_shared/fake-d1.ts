// Minimal D1 stand-in over node:sqlite so handler logic can be tested against real SQL.
import { DatabaseSync } from "node:sqlite";

class Stmt {
  db: DatabaseSync;
  sql: string;
  args: unknown[];
  constructor(db: DatabaseSync, sql: string, args: unknown[] = []) {
    this.db = db;
    this.sql = sql;
    this.args = args;
  }
  bind(...args: unknown[]) { return new Stmt(this.db, this.sql, args); }
  async first<T>() { return (this.db.prepare(this.sql).get(...(this.args as never[])) as T | undefined) ?? null; }
  async all<T>() { return { results: this.db.prepare(this.sql).all(...(this.args as never[])) as T[] }; }
  runNow() {
    const r = this.db.prepare(this.sql).run(...(this.args as never[]));
    return { success: true, meta: { changes: Number(r.changes) } };
  }
  async run() { return this.runNow(); }
}

export function fakeD1(schema: string) {
  const db = new DatabaseSync(":memory:");
  db.exec(schema);
  return {
    raw: db,
    d1: {
      prepare: (sql: string) => new Stmt(db, sql),
      // Like D1: all of the statements, or none of them.
      batch: async (stmts: Stmt[]) => {
        db.exec("BEGIN");
        try {
          const out = stmts.map((s) => s.runNow());
          db.exec("COMMIT");
          return out;
        } catch (e) {
          db.exec("ROLLBACK");
          throw e;
        }
      },
    } as unknown as D1Database,
  };
}

// Calls a Pages Function the way the platform would, minus the platform.
export function call(handler: unknown, request: Request, env: object): Promise<Response> {
  return (handler as (ctx: object) => Promise<Response>)({ request, env, params: {}, waitUntil() {} });
}
