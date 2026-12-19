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
  async run() {
    const r = this.db.prepare(this.sql).run(...(this.args as never[]));
    return { success: true, meta: { changes: Number(r.changes) } };
  }
}

export function fakeD1(schema: string) {
  const db = new DatabaseSync(":memory:");
  db.exec(schema);
  return {
    raw: db,
    d1: { prepare: (sql: string) => new Stmt(db, sql) } as unknown as D1Database,
  };
}
