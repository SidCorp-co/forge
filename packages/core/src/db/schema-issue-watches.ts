import { sql } from 'drizzle-orm';
import { check, index, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { issues, users } from './schema.js';

/** Where a watch reads: what Forge already logs, or a platform's run log (`workflow_runs`). */
export const WATCH_SOURCES = [
  'support_actions',
  'room_turns',
  'agent_session_events',
  'workflow_runs',
  'sentry',
  'app_logs',
  'metrics',
] as const;
export type WatchSource = (typeof WATCH_SOURCES)[number];

export interface WatchScope {
  kind?: string | undefined;
  workflow?: string | undefined;
  shop?: string | undefined;
  /** The binding a `workflow_runs` watch reads, where two bindings name its store (ISS-2390). */
  binding?: string | undefined;
}

export interface WatchEvidence {
  id: string;
  at: string;
  excerpt: string;
  run?: string;
  step?: number;
}

/** `open` until a settle writes one of the three outcomes. */
export const WATCH_STATUSES = ['open', 'passed', 'tripped', 'unwitnessed'] as const;
export type WatchStatus = (typeof WATCH_STATUSES)[number];

const quoted = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

// ISS-1638 (REQ-122 BC-11..15): a live criterion is a WATCH stored on the issue, never a hold on its
// close: a query over what Forge already logs (`source`, narrowed by `scope`) with the behaviour
// expected (`expected_pattern`), the bad pattern and a deadline. `issues/watches/watch-settle.ts` reads
// rows made after `since` and writes the one outcome with the rows it cited in `evidence`: `passed`
// (expected observed), `tripped` (bad pattern observed: the issue reopens itself), `unwitnessed`
// (the deadline came with nothing: listed in the owner's daily line, blocking nothing).
export const issueWatches = pgTable(
  'issue_watches',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    issueId: uuid('issue_id')
      .notNull()
      .references(() => issues.id, { onDelete: 'cascade' }),
    /** The criterion this watch stands for, where it came from one. */
    criterion: integer('criterion'),
    source: text('source', { enum: WATCH_SOURCES }).notNull(),
    /** Narrows the source: `{ kind?: string }` for support actions, `{ role?: string }` for room turns. */
    scope: jsonb('scope').$type<WatchScope>().notNull().default(sql`'{}'::jsonb`),
    /** A Postgres regular expression over the row's text; a match is the expected behaviour. */
    expectedPattern: text('expected_pattern').notNull(),
    /** A Postgres regular expression over the row's text; a match is the bad pattern. */
    badPattern: text('bad_pattern').notNull(),
    /** Only rows at or after this count: the moment the watched build was served. */
    since: timestamp('since', { withTimezone: true }).notNull().defaultNow(),
    deadline: timestamp('deadline', { withTimezone: true }).notNull(),
    status: text('status', { enum: WATCH_STATUSES }).notNull().default('open'),
    /** The rows the outcome cites: `[{ id, at, excerpt }]`. */
    evidence: jsonb('evidence').$type<WatchEvidence[]>(),
    unreadReason: text('unread_reason'),
    settledAt: timestamp('settled_at', { withTimezone: true }),
    createdBy: uuid('created_by')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    issueIdx: index('issue_watches_issue_idx').on(t.issueId),
    openIdx: index('issue_watches_open_idx').on(t.deadline).where(sql`status = 'open'`),
    sourceChk: check('issue_watches_source_chk', sql`${t.source} IN (${quoted(WATCH_SOURCES)})`),
    statusChk: check('issue_watches_status_chk', sql`${t.status} IN (${quoted(WATCH_STATUSES)})`),
    settledChk: check(
      'issue_watches_settled_chk',
      sql`(${t.status} = 'open') = (${t.settledAt} IS NULL)`,
    ),
  }),
);
