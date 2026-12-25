import { MASTER_FAILURE_KINDS } from '@forge/contracts/master-failure';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  index,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { agentSessions } from './schema-agent-sessions.js';
import { devices } from './schema-devices.js';
import { masterPasses } from './schema-master-passes.js';
import { projects } from './schema-projects.js';

// The owner's stand-down of a project's master as the box ledger holds it, kept by the verdict
// sweep so a replacement asked of a stood-down project is refused naming it (ISS-1639).
export const masterStandDowns = pgTable('master_stand_downs', {
  projectId: uuid('project_id')
    .primaryKey()
    .references(() => projects.id, { onDelete: 'cascade' }),
  deviceId: uuid('device_id').references(() => devices.id, { onDelete: 'set null' }),
  stoodDownBy: text('stood_down_by').notNull(),
  stoodDownAt: timestamp('stood_down_at', { withTimezone: true }).notNull(),
  why: text('why'),
  seenAt: timestamp('seen_at', { withTimezone: true }).notNull().defaultNow(),
});

// A master that failed without saying so: one open row per (project, box, kind), told once.
export const masterFailures = pgTable(
  'master_failures',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    deviceId: uuid('device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    sessionId: uuid('session_id').references(() => agentSessions.id, { onDelete: 'set null' }),
    kind: text('kind', { enum: MASTER_FAILURE_KINDS }).notNull(),
    detail: text('detail').notNull(),
    detectedAt: timestamp('detected_at', { withTimezone: true }).notNull().defaultNow(),
    toldAt: timestamp('told_at', { withTimezone: true }),
    clearedAt: timestamp('cleared_at', { withTimezone: true }),
    wokenAt: timestamp('woken_at', { withTimezone: true }),
  },
  (t) => ({
    oneOpenUq: uniqueIndex('master_failures_one_open_uq')
      .on(t.projectId, t.deviceId, t.kind)
      .where(sql`cleared_at IS NULL`),
    deviceOpenIdx: index('master_failures_device_open_idx')
      .on(t.deviceId)
      .where(sql`cleared_at IS NULL`),
    kindChk: check(
      'master_failures_kind_chk',
      sql`${t.kind} IN (${sql.raw(MASTER_FAILURE_KINDS.map((k) => `'${k}'`).join(', '))})`,
    ),
    toldAfterDetectedChk: check(
      'master_failures_told_after_detected_chk',
      sql`${t.toldAt} IS NULL OR ${t.toldAt} >= ${t.detectedAt}`,
    ),
  }),
);

// One alert per outage of a project's master (ISS-2259): the row is the dedupe record, open from
// the first alert until the master is placed again, so a second trigger or heartbeat in the same
// outage adds none. `entity_id` is the operator notice the recovery resolves.
export const masterOutages = pgTable(
  'master_outages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    trigger: text('trigger').notNull(),
    detail: text('detail').notNull(),
    entityId: text('entity_id').notNull(),
    openedAt: timestamp('opened_at', { withTimezone: true }).notNull().defaultNow(),
    alertedAt: timestamp('alerted_at', { withTimezone: true }),
    recoveredAt: timestamp('recovered_at', { withTimezone: true }),
    recoveryToldAt: timestamp('recovery_told_at', { withTimezone: true }),
  },
  (t) => ({
    oneOpenUq: uniqueIndex('master_outages_one_open_uq')
      .on(t.projectId)
      .where(sql`recovered_at IS NULL`),
  }),
);

// What a closed pass used, beside the pass because a closed pass is final (master_pass_guard).
export const masterPassCosts = pgTable(
  'master_pass_costs',
  {
    passId: uuid('pass_id')
      .primaryKey()
      .references(() => masterPasses.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    day: date('day').notNull(),
    tokensInput: bigint('tokens_input', { mode: 'number' }).notNull(),
    tokensOutput: bigint('tokens_output', { mode: 'number' }).notNull(),
    tokensCacheRead: bigint('tokens_cache_read', { mode: 'number' }).notNull(),
    tokensCacheCreation: bigint('tokens_cache_creation', { mode: 'number' }).notNull(),
    weighed: bigint('weighed', { mode: 'number' }).notNull(),
    // what the pass's first call read in; null where the box did not say
    firstCall: bigint('first_call', { mode: 'number' }),
    didNothing: boolean('did_nothing').notNull(),
    costly: boolean('costly').notNull(),
  },
  (t) => ({
    projectDayIdx: index('master_pass_costs_project_day_idx').on(t.projectId, t.day),
    firstCallChk: check(
      'master_pass_costs_first_call_chk',
      sql`${t.firstCall} IS NULL OR ${t.firstCall} >= 0`,
    ),
    nonnegChk: check(
      'master_pass_costs_nonneg_chk',
      sql`${t.tokensInput} >= 0 AND ${t.tokensOutput} >= 0 AND ${t.tokensCacheRead} >= 0 AND ${t.tokensCacheCreation} >= 0 AND ${t.weighed} >= 0`,
    ),
  }),
);

// The one line a day told to the owner for a project, once.
export const masterTokenDays = pgTable(
  'master_token_days',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    day: date('day').notNull(),
    toldAt: timestamp('told_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({ pk: primaryKey({ columns: [t.projectId, t.day] }) }),
);
