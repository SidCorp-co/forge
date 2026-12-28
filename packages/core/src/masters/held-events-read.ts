import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import type { EventWatched, HeldEventKind, HeldEvents } from './ports.js';

type Row = { ref: string; state: string; open: boolean };
type DbKind = Exclude<HeldEventKind, 'merge' | 'branch'>;
const DB_KINDS: ReadonlySet<HeldEventKind> = new Set(['question', 'case', 'variable']);

const prefixes = (refs: readonly string[]) =>
  sql`ARRAY[${sql.join(
    refs.map((r) => sql`${r.toLowerCase()}`),
    sql`, `,
  )}]::text[]`;

function readOf(kind: DbKind, projectId: string, refs: readonly string[], now: Date) {
  if (kind === 'question') {
    return sql`SELECT r.ref, q.status AS state, q.status = 'open' AS open
      FROM unnest(${prefixes(refs)}) AS r(ref)
      JOIN LATERAL (SELECT status FROM agent_questions
                     WHERE project_id = ${projectId}::uuid AND id::text LIKE r.ref || '%'
                     ORDER BY created_at DESC LIMIT 1) q ON true`;
  }
  if (kind === 'case') {
    return sql`SELECT r.ref,
        CASE WHEN c.state = 'resolved' THEN 'resolved'
             WHEN c.follow_up_at IS NOT NULL THEN 'due ' || to_char(c.follow_up_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI"Z"')
             ELSE c.state END AS state,
        c.state <> 'resolved' AND (c.follow_up_at IS NULL OR c.follow_up_at > ${now.toISOString()}::timestamptz) AS open
      FROM unnest(${prefixes(refs)}) AS r(ref)
      JOIN LATERAL (SELECT state, follow_up_at FROM cases
                     WHERE project_id = ${projectId}::uuid AND id::text LIKE r.ref || '%'
                     ORDER BY created_at DESC LIMIT 1) c ON true`;
  }
  return sql`SELECT r.ref, CASE WHEN v.n > 0 THEN 'set' ELSE 'not set' END AS state, v.n = 0 AS open
    FROM unnest(ARRAY[${sql.join(
      refs.map((r) => sql`${r}`),
      sql`, `,
    )}]::text[]) AS r(ref)
    CROSS JOIN LATERAL (SELECT count(*)::int AS n FROM project_variables
                         WHERE project_id = ${projectId}::uuid AND key = r.ref) v`;
}

/** The questions, cases and variables a master's holds name, each read as happened or not (FB-1543); an unknown one is left out. A merge or branch is the source host's (`execution-ports-held-host.ts`). */
export async function heldEventsOf(
  projectId: string,
  named: HeldEvents,
  now: Date,
): Promise<EventWatched[]> {
  const kinds = (Object.keys(named) as HeldEventKind[]).filter(
    (k): k is DbKind => DB_KINDS.has(k) && named[k].length > 0,
  );
  const read = await Promise.all(
    kinds.map(async (kind) => {
      const rows = (await db.execute(
        readOf(kind, projectId, named[kind], now),
      )) as unknown as Row[];
      const byRef = new Map(rows.map((r) => [r.ref.toLowerCase(), r]));
      return named[kind].flatMap((ref) => {
        const row = byRef.get(ref.toLowerCase());
        return row ? [{ what: `${kind} ${ref}`, state: row.state, open: row.open }] : [];
      });
    }),
  );
  return read.flat();
}
