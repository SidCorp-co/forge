// The local sink's file: SQLite through `node:sqlite`, which ships inside Node (>=22.13), so the
// package adds no dependency (buy-before-build: better-sqlite3 is in no manifest of this repo, and a
// native build on every agent's box is the cost it would add). One table of JSON documents keeps the
// schema as small as the six row kinds need; the engine filters in code, which a single agent's tree
// (hundreds of rows) affords. A transaction is `BEGIN IMMEDIATE`: one writer at a time, all or none.

import { DatabaseSync } from 'node:sqlite';

export class DocStore {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    // a file store commits many small writes: WAL with NORMAL sync keeps each one cheap and crash-safe
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS docs (kind TEXT NOT NULL, id TEXT NOT NULL, n INTEGER NOT NULL, doc TEXT NOT NULL, PRIMARY KEY (kind, id))',
    );
    this.db.exec('CREATE INDEX IF NOT EXISTS docs_kind_n ON docs (kind, n)');
  }

  all<T>(kind: string): T[] {
    const rows = this.db.prepare('SELECT doc FROM docs WHERE kind = ? ORDER BY n').all(kind);
    return rows.map((r) => JSON.parse(String(r.doc)) as T);
  }

  get<T>(kind: string, id: string): T | null {
    const row = this.db.prepare('SELECT doc FROM docs WHERE kind = ? AND id = ?').get(kind, id);
    return row ? (JSON.parse(String(row.doc)) as T) : null;
  }

  /** Insert, or replace in place: a row keeps the order it was first written in. */
  put(kind: string, id: string, doc: object): void {
    const next = this.db.prepare('SELECT COALESCE(MAX(n), 0) + 1 AS n FROM docs WHERE kind = ?').get(kind);
    this.db
      .prepare(
        'INSERT INTO docs (kind, id, n, doc) VALUES (?, ?, ?, ?) ON CONFLICT (kind, id) DO UPDATE SET doc = excluded.doc',
      )
      .run(kind, id, Number(next?.n ?? 1), JSON.stringify(doc));
  }

  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      this.db.exec('COMMIT');
      return out;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  close(): void {
    this.db.close();
  }
}
