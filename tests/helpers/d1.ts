/**
 * Minimal Cloudflare D1 implementation backed by Node's built-in SQLite (node:sqlite).
 * Executes the real migration SQL, so repository queries are tested against a real SQLite engine
 * (D1 is SQLite). Only the subset of the D1 API used by TraceMind is implemented.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

type Param = null | number | bigint | string | Uint8Array;

function norm(params: unknown[]): Param[] {
  return params.map((p) => (p === undefined ? null : typeof p === "boolean" ? (p ? 1 : 0) : (p as Param)));
}

export function createD1(): D1Database & { raw: DatabaseSync } {
  const db = new DatabaseSync(":memory:");
  const dir = join(process.cwd(), "migrations");
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".sql")).sort()) db.exec(readFileSync(join(dir, f), "utf8"));

  class Stmt {
    constructor(
      readonly sql: string,
      readonly params: Param[] = [],
    ) {}
    bind(...p: unknown[]) {
      return new Stmt(this.sql, norm(p));
    }
    async all<T>() {
      const rows = db.prepare(this.sql).all(...this.params) as T[];
      return { results: rows.map((r) => ({ ...(r as object) }) as T), success: true, meta: {} };
    }
    async first<T>(col?: string) {
      const row = db.prepare(this.sql).get(...this.params) as Record<string, unknown> | undefined;
      if (!row) return null;
      return (col ? row[col] : { ...row }) as T;
    }
    async run() {
      const r = db.prepare(this.sql).run(...this.params);
      return { success: true, results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
    }
    async raw() {
      const stmt = db.prepare(this.sql);
      return stmt.all(...this.params).map((r) => Object.values(r as object));
    }
  }

  const api = {
    raw: db,
    prepare: (sql: string) => new Stmt(sql),
    batch: async (stmts: Stmt[]) => {
      db.exec("BEGIN");
      try {
        const out = [];
        for (const s of stmts) out.push(await s.run());
        db.exec("COMMIT");
        return out;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
    exec: async (sql: string) => {
      db.exec(sql);
      return { count: 0, duration: 0 };
    },
  };
  return api as unknown as D1Database & { raw: DatabaseSync };
}

export function testCtx(): ExecutionContext {
  const pending: Promise<unknown>[] = [];
  return {
    waitUntil: (p: Promise<unknown>) => void pending.push(p),
    passThroughOnException: () => {},
    props: {},
  } as unknown as ExecutionContext;
}
