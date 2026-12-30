// What a watch can read (ISS-1638): the rows Forge already logs, each as (id, at, text) over a project
// and a window, and a connected platform's workflow run log (`workflow_runs`, ISS-2283, read in
// `watch-runs.ts`). A source core reads nowhere (`sentry`, `app_logs`, `metrics`) is REFUSED by name
// when the watch is stored, never stored and left to settle as "unwitnessed": a watch nothing can read
// would report silence forever (`VISION: state-never-lies`).

import { type SQL, sql } from 'drizzle-orm';
import type { Tx } from '../../db/client.js';
import type { WatchSource } from '../../db/schema-issue-watches.js';

/** One log row a watch read, as the outcome cites it. */
export interface WatchRow {
  id: string;
  at: string;
  excerpt: string;
  /** A workflow run's id and step, where the row is one. */
  run?: string;
  step?: number;
}

/** The sources this core reads from its own tables. */
const TABLE_WATCH_SOURCES = [
  'support_actions',
  'room_turns',
  'agent_session_events',
] as const satisfies readonly WatchSource[];

/** The sources this core reads; the rest are named in the refusal. */
export const READABLE_WATCH_SOURCES = [
  ...TABLE_WATCH_SOURCES,
  'workflow_runs',
] as const satisfies readonly WatchSource[];

export function isReadableSource(
  source: string,
): source is (typeof READABLE_WATCH_SOURCES)[number] {
  return (READABLE_WATCH_SOURCES as readonly string[]).includes(source);
}

/** The rows of `source` in the project at or after `since` whose text matches `pattern`, newest first. */
export async function readWatchRows(
  executor: Pick<Tx, 'execute'>,
  args: {
    source: (typeof TABLE_WATCH_SOURCES)[number];
    projectId: string;
    scope: { kind?: string | undefined };
    pattern: string;
    since: Date;
    limit: number;
  },
): Promise<WatchRow[]> {
  const since = args.since.toISOString();
  let query: SQL;
  if (args.source === 'agent_session_events') {
    query = sql`
      SELECT e.id::text AS id, e.ts AS at, left(e.data::text, 300) AS excerpt
        FROM agent_session_events e JOIN agent_sessions s ON s.id = e.agent_session_id
       WHERE s.project_id = ${args.projectId}::uuid AND e.ts >= ${since}::timestamptz
         AND e.data::text ~ ${args.pattern}
       ORDER BY e.ts DESC LIMIT ${args.limit}`;
  } else {
    const kinds =
      args.source === 'room_turns'
        ? sql`a.kind = 'reply'`
        : args.scope.kind
          ? sql`a.kind = ${args.scope.kind}`
          : sql`true`;
    query = sql`
      SELECT a.id::text AS id, a.created_at AS at,
             left(concat_ws(' ', a.kind, a.tool, a.input::text, a.output::text), 300) AS excerpt
        FROM support_actions a
       WHERE a.project_id = ${args.projectId}::uuid AND a.created_at >= ${since}::timestamptz
         AND ${kinds}
         AND concat_ws(' ', a.kind, a.tool, a.input::text, a.output::text) ~ ${args.pattern}
       ORDER BY a.created_at DESC LIMIT ${args.limit}`;
  }
  const rows = (await executor.execute(query)) as unknown as Array<{
    id: string;
    at: Date | string;
    excerpt: string;
  }>;
  return rows.map((r) => ({
    id: r.id,
    at: new Date(r.at).toISOString(),
    excerpt: r.excerpt,
  }));
}
