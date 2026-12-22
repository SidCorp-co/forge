import type { ScheduleRunRecord } from '@forge/contracts/schedules';
import {
  SCHEDULE_RUN_SKIP_REASONS,
  SCHEDULE_RUN_STATUSES,
  SCHEDULE_RUN_TRIGGERS,
} from '@forge/contracts/schedules';
import { relations, sql } from 'drizzle-orm';
import {
  check,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { agentSessions } from './schema-agent-sessions.js';
import { users } from './schema-auth.js';
import { pipelineRuns } from './schema-pipeline.js';
import { projects } from './schema-projects.js';
import { schedules } from './schema-schedules.js';

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

// One row per fire of every kind (design automation, steps tick, route, skipped, settle and
// fires_table). A prompt fire carries the session it started; a fire that ran nothing says why in
// `reason` or `refusal`. A schedule's last status is its newest fire, read, never stored.
export const scheduleRuns = pgTable(
  'schedule_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    scheduleId: uuid('schedule_id')
      .notNull()
      .references(() => schedules.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    trigger: text('trigger', { enum: SCHEDULE_RUN_TRIGGERS }).notNull(),
    status: text('status', { enum: SCHEDULE_RUN_STATUSES }).notNull(),
    reason: text('reason', { enum: SCHEDULE_RUN_SKIP_REASONS }),
    refusal: text('refusal'),
    disposition: text('disposition'),
    sessionId: uuid('session_id').references(() => agentSessions.id, { onDelete: 'set null' }),
    pipelineRunId: uuid('pipeline_run_id').references(() => pipelineRuns.id, {
      onDelete: 'set null',
    }),
    output: text('output'),
    error: text('error'),
    /** Who a script fire read Forge as (REQ-37 BC-9); null where it had nobody to read as, or ran no script. */
    runAs: uuid('run_as').references(() => users.id, { onDelete: 'set null' }),
    /** Every read a script fire made through ctx.forge.get, with its status; null for any other fire. */
    reads: jsonb('reads'),
    /** Every ops call a script fire made, by name with its outcome (REQ-87 BC-4); null for any other fire. */
    opsCalls: jsonb('ops_calls'),
    /** Every feedback filing a script fire made: the item filed or joined, or why it was refused. */
    filings: jsonb('filings'),
    /** The state a script fire left where it changed it; null where it did not. */
    stateAfter: jsonb('state_after'),
    /** The four-line record a scheduled agent run posted before its turn ended (ISS-2047); null where it posted none. */
    runRecord: jsonb('run_record').$type<ScheduleRunRecord>(),
    /** When the schedule's owner was told this settled agent run left no record. */
    recordFlaggedAt: timestamp('record_flagged_at', { withTimezone: true }),
    /** When the sweep counted this settled run toward its schedule's no-action streak. */
    judgedAt: timestamp('judged_at', { withTimezone: true }),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    scheduleCreatedIdx: index('schedule_runs_schedule_created_idx').on(t.scheduleId, t.createdAt),
    unjudgedIdx: index('schedule_runs_unjudged_idx')
      .on(t.createdAt)
      .where(sql`judged_at IS NULL AND session_id IS NOT NULL`),
    sessionUq: uniqueIndex('schedule_runs_session_uq')
      .on(t.sessionId)
      .where(sql`session_id IS NOT NULL`),
    triggerChk: check(
      'schedule_runs_trigger_chk',
      sql`${t.trigger} IN (${inList(SCHEDULE_RUN_TRIGGERS)})`,
    ),
    statusChk: check(
      'schedule_runs_status_chk',
      sql`${t.status} IN (${inList(SCHEDULE_RUN_STATUSES)})`,
    ),
    reasonChk: check(
      'schedule_runs_reason_chk',
      sql`(${t.status} = 'skipped') = (${t.reason} IS NOT NULL) AND (${t.reason} IS NULL OR ${t.reason} IN (${inList(SCHEDULE_RUN_SKIP_REASONS)}))`,
    ),
    refusalChk: check(
      'schedule_runs_refusal_chk',
      sql`${t.refusal} IS NULL OR (${t.status} IN ('failed', 'skipped') AND ${t.refusal} ~ '^[A-Z][A-Z0-9_]*$')`,
    ),
    readsChk: check(
      'schedule_runs_reads_chk',
      sql`${t.reads} IS NULL OR jsonb_typeof(${t.reads}) = 'array'`,
    ),
    scriptRecordChk: check(
      'schedule_runs_script_record_chk',
      sql`(${t.opsCalls} IS NULL OR jsonb_typeof(${t.opsCalls}) = 'array') AND (${t.filings} IS NULL OR jsonb_typeof(${t.filings}) = 'array') AND (${t.stateAfter} IS NULL OR jsonb_typeof(${t.stateAfter}) = 'object')`,
    ),
    runRecordChk: check(
      'schedule_runs_run_record_chk',
      sql`${t.runRecord} IS NULL OR jsonb_typeof(${t.runRecord}) = 'object'`,
    ),
    finishedChk: check(
      'schedule_runs_finished_chk',
      sql`(${t.status} = 'running') = (${t.finishedAt} IS NULL)`,
    ),
  }),
);

export const scheduleRunsRelations = relations(scheduleRuns, ({ one }) => ({
  schedule: one(schedules, { fields: [scheduleRuns.scheduleId], references: [schedules.id] }),
  project: one(projects, { fields: [scheduleRuns.projectId], references: [projects.id] }),
  session: one(agentSessions, {
    fields: [scheduleRuns.sessionId],
    references: [agentSessions.id],
  }),
}));
