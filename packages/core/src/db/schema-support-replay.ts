// ISS-1528 (orchestrator ruling 2026-12-02), owned by the `support` domain beside its rooms
// (`schema-support.ts`): what the per-release replay of the room agent's replies keeps. Real room
// threads are read inside core alone, masked, and kept here; they are never committed to git and no
// route, tool or door reads them out: the only reader is the release check, in core's own process
// (`support/reply-replay-store.ts`), so the access grant over these rows is core's and nobody's else.

import { sql } from 'drizzle-orm';
import {
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { projects } from './schema-projects.js';
import { supportRooms } from './schema-support.js';

/**
 * What a release's replay concluded. Every release the handler is given leaves one row: `not_required`
 * (no room agent file touched, `reason` says why) and `error` (the handler failed, `reason` is the error).
 */
export const REPLAY_CHECK_VERDICTS = ['pass', 'fail', 'not_run', 'not_required', 'error'] as const;

/**
 * One redacted thread fixture per configured thread (`support/reply-replay-threads.ts`): the export step
 * writes it and writes it again each time it runs, so the row is the latest export. `fixture` is the
 * masked `ThreadFixture`, which states how it was masked; nothing in it is a stored message as written.
 */
export const supportReplayFixtures = pgTable(
  'support_replay_fixtures',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    /** The room's project: the project whose `support.term` list the masking kept. */
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    roomId: uuid('room_id')
      .notNull()
      .references(() => supportRooms.id, { onDelete: 'cascade' }),
    /** The configured name of the thread: what a finding and a `not_run` name, never its chat id. */
    name: text('name').notNull(),
    fixture: jsonb('fixture').notNull(),
    exportedAt: timestamp('exported_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    nameUq: uniqueIndex('support_replay_fixtures_name_uq').on(t.name),
    projectIdx: index('support_replay_fixtures_project_idx').on(t.projectId),
  }),
);

/**
 * The replay's conclusion on one release run: pass, fail, not_run, not_required or error, naming the thread and rule of
 * each finding or why nothing ran. `reopened` holds the room-agent issues a fail sent back.
 */
export const supportReplayChecks = pgTable(
  'support_replay_checks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    /** The release run the check judged. */
    runId: uuid('run_id').notNull(),
    version: text('version').notNull(),
    verdict: text('verdict', { enum: REPLAY_CHECK_VERDICTS }).notNull(),
    reason: text('reason').notNull(),
    touched: text('touched').array().notNull().default(sql`'{}'::text[]`),
    threads: integer('threads').notNull().default(0),
    replies: integer('replies').notNull().default(0),
    findings: jsonb('findings').notNull().default(sql`'[]'::jsonb`),
    reopened: uuid('reopened').array().notNull().default(sql`'{}'::uuid[]`),
    /** The reply-rule breaches (`{room, rule}`) the replay counted over its build's window; null where it counted none (ISS-1534: a repeat is read from the previous row). */
    barBreaches: jsonb('bar_breaches'),
    shape: jsonb('shape'),
    checkedAt: timestamp('checked_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    runUq: uniqueIndex('support_replay_checks_run_uq').on(t.runId),
    projectIdx: index('support_replay_checks_project_idx').on(t.projectId, t.checkedAt),
    verdictChk: check(
      'support_replay_checks_verdict_chk',
      sql`${t.verdict} IN ('pass', 'fail', 'not_run', 'not_required', 'error')`,
    ),
  }),
);

/** What a daily breach did: recorded and shown, warned (a judge finding repeated while uncalibrated), or (a repeat) sent the owning issues back. */
export const REPLY_BAR_STAGES = ['observed', 'warned', 'reopened'] as const;

/**
 * One reply rule or case count a room broke on one day (ISS-1540): the first is `observed`, a repeat inside
 * fourteen days is `reopened` with the issues it sent back. One row per project, room, rule and day, so a
 * rerun of the same day writes nothing. Holds counts and the rule's words, never a message.
 */
export const supportReplyBarDays = pgTable(
  'support_reply_bar_days',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    room: text('room').notNull(),
    rule: text('rule').notNull(),
    day: date('day').notNull(),
    detail: text('detail').notNull(),
    stage: text('stage', { enum: REPLY_BAR_STAGES }).notNull(),
    reopened: uuid('reopened').array().notNull().default(sql`'{}'::uuid[]`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    dayUq: uniqueIndex('support_reply_bar_days_day_uq').on(t.projectId, t.room, t.rule, t.day),
    stageChk: check(
      'support_reply_bar_days_stage_chk',
      sql`${t.stage} IN ('observed', 'warned', 'reopened')`,
    ),
  }),
);
