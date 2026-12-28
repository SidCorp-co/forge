import {
  MASTER_PASS_CLOSE_REASONS,
  MASTER_PASS_TRIGGERS,
  MASTER_VERBS,
  type MasterPassRefusal,
  type MasterPassSkip,
} from '@forge/contracts/master-standing';
import { MASTER_PASS_MODELS } from '@forge/contracts/master-verdict';
import { sql } from 'drizzle-orm';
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
import { projects } from './schema-projects.js';

// a pass is evidence the board reads (design agent-run-standing decision: passes are stored, one row
// per pass), so the box is never its only witness; a closed row is final, enforced by master_pass_guard()
export const masterPasses = pgTable(
  'master_passes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    masterSessionId: uuid('master_session_id')
      .notNull()
      .references(() => agentSessions.id, { onDelete: 'cascade' }),
    verb: text('verb', { enum: MASTER_VERBS }).notNull(),
    issueKey: text('issue_key'),
    trigger: text('trigger', { enum: MASTER_PASS_TRIGGERS }).notNull().default('nudge'),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    dispatched: text('dispatched').array().notNull().default(sql`ARRAY[]::text[]`),
    skipped: jsonb('skipped').$type<MasterPassSkip[]>().notNull().default(sql`'[]'::jsonb`),
    parked: text('parked').array().notNull().default(sql`ARRAY[]::text[]`),
    refusal: jsonb('refusal').$type<MasterPassRefusal>(),
    closeReason: text('close_reason', { enum: MASTER_PASS_CLOSE_REASONS }),
    // the tier the pass's session was started on (REQ-122 BC-5); null where the box did not say
    model: text('model', { enum: MASTER_PASS_MODELS }),
    // the digest of the owed work the pass read, stamped by the first verdict that finds it open (ISS-2283)
    readDigest: text('read_digest'),
  },
  (t) => ({
    oneOpenPerSessionUq: uniqueIndex('master_passes_one_open_uq')
      .on(t.masterSessionId)
      .where(sql`ended_at IS NULL`),
    projectStartedIdx: index('master_passes_project_started_idx').on(t.projectId, t.startedAt),
    projectEndedIdx: index('master_passes_project_ended_idx').on(t.projectId, t.endedAt),
    verbChk: check(
      'master_passes_verb_chk',
      sql`${t.verb} IN (${sql.raw(MASTER_VERBS.map((v) => `'${v}'`).join(', '))})`,
    ),
    modelChk: check(
      'master_passes_model_chk',
      sql`${t.model} IS NULL OR ${t.model} IN (${sql.raw(MASTER_PASS_MODELS.map((v) => `'${v}'`).join(', '))})`,
    ),
    triggerChk: check(
      'master_passes_trigger_chk',
      sql`${t.trigger} IN (${sql.raw(MASTER_PASS_TRIGGERS.map((v) => `'${v}'`).join(', '))})`,
    ),
    refusalShapeChk: check(
      'master_passes_refusal_shape_chk',
      sql`${t.refusal} IS NULL OR (${t.endedAt} IS NOT NULL AND jsonb_typeof(${t.refusal}) = 'object' AND cardinality(${t.dispatched}) = 0 AND cardinality(${t.parked}) = 0 AND ${t.skipped} = '[]'::jsonb)`,
    ),
    closeReasonChk: check(
      'master_passes_close_reason_chk',
      sql`${t.closeReason} IS NULL OR (${t.endedAt} IS NOT NULL AND ${t.closeReason} IN (${sql.raw(MASTER_PASS_CLOSE_REASONS.map((v) => `'${v}'`).join(', '))}))`,
    ),
    endedAfterStartChk: check(
      'master_passes_ended_after_start_chk',
      sql`${t.endedAt} IS NULL OR ${t.endedAt} >= ${t.startedAt}`,
    ),
    skippedShapeChk: check(
      'master_passes_skipped_shape_chk',
      sql`jsonb_typeof(${t.skipped}) = 'array'`,
    ),
    openPassReportsNothingChk: check(
      'master_passes_open_reports_nothing_chk',
      sql`${t.endedAt} IS NOT NULL OR (cardinality(${t.dispatched}) = 0 AND cardinality(${t.parked}) = 0 AND ${t.skipped} = '[]'::jsonb)`,
    ),
  }),
);

export type MasterPassRow = typeof masterPasses.$inferSelect;
