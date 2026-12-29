/**
 * Who hears that a table was written, once the write commits: every statement the query client
 * sends passes `heardStatement` (`db/client.ts`), so a listener hears an insert, update or delete however
 * the module that made it spelled it, through drizzle or raw sql. A listener learns only that a
 * table was written, never the row: it reads what it needs (ISS-2304 r14).
 */

const WRITE =
  /\b(?:insert\s+into|delete\s+from|update)\s+(?!(?:set|of|skip|nowait)\b)"?([a-z_][a-z0-9_]*)"?/gi;
const SHAPES_KEPT = 4_000;

interface Listener {
  tables: ReadonlySet<string>;
  hear: () => void;
}

const listeners: Listener[] = [];
const shapes = new Map<string, readonly string[]>();

/** Calls `hear` after each committed statement that inserts into, updates or deletes from one of `tables`. */
export function onTableWrite(tables: readonly string[], hear: () => void): () => void {
  const listener = { tables: new Set(tables), hear };
  listeners.push(listener);
  return () => {
    const at = listeners.indexOf(listener);
    if (at >= 0) listeners.splice(at, 1);
  };
}

/** The tables `text` inserts into, updates or deletes from; a `FOR UPDATE` lock or an upsert's `DO UPDATE` names none. */
export function tablesWrittenBy(text: string): readonly string[] {
  const held = shapes.get(text);
  if (held) return held;
  const tables = [...text.matchAll(WRITE)].map((m) => (m[1] ?? '').toLowerCase());
  if (shapes.size >= SHAPES_KEPT) shapes.clear();
  shapes.set(text, tables);
  return tables;
}

/** Hands `text` to every listener of a table it writes, through `defer` (after the commit). */
export function heardStatement(text: string, defer: (fn: () => void) => void): void {
  if (listeners.length === 0) return;
  const tables = tablesWrittenBy(text);
  if (tables.length === 0) return;
  for (const l of listeners) if (tables.some((t) => l.tables.has(t))) defer(l.hear);
}
