import {
  RELEASE_ATTEMPT_STAGES,
  RELEASE_HOLD_OWERS,
  type ReleaseAttemptStage,
  type ReleaseCarriedCriterion,
  type ReleaseCutAs,
} from '@forge/contracts/releases';
import { type InferSelectModel, sql } from 'drizzle-orm';
import {
  check,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './schema-auth.js';
import { chatTemporaryAccounts } from './schema-chat-temporary-accounts.js';
import { issues } from './schema-issues.js';
import { pipelineRuns } from './schema-pipeline.js';
import { projects } from './schema-projects.js';

export { RELEASE_ATTEMPT_STAGES, type ReleaseAttemptStage };

export const releaseAttempts = pgTable(
  'release_attempts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: uuid('run_id')
      .notNull()
      .references(() => pipelineRuns.id, { onDelete: 'cascade' }),
    stage: text('stage').$type<ReleaseAttemptStage>().notNull(),
    idempotencyKey: text('idempotency_key').notNull(),
    commit: text('commit'),
    providerRef: text('provider_ref'),
    health: text('health').$type<'up' | 'down'>(),
    identity: text('identity'),
    /** Core's verdict. NULL until the act reports back; `recorded` where the agent's record is the
     *  release (ISS-851, owner 2026-11-01), a complete state. */
    verdict: text('verdict').$type<'ok' | 'failed' | 'recorded'>(),
    /** Why the verdict, in core's words. */
    verdictReason: text('verdict_reason'),
    /** One line per probe, in declaration order, whatever the outcome. */
    readings: jsonb('readings').$type<string[]>(),
    /** The agent's own account of this act, stored beside the verdict. */
    account: text('account'),
    /** When the intent was recorded — BEFORE the act it describes. */
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
    /** When the act reported back. NULL means it never did. */
    settledAt: timestamp('settled_at', { withTimezone: true }),
  },
  (t) => ({
    runKeyUq: unique('release_attempts_run_key_uq').on(t.runId, t.idempotencyKey),
    runIdx: index('release_attempts_run_idx').on(t.runId, t.startedAt),
    stageChk: check(
      'release_attempts_stage_chk',
      sql`${t.stage} IN (${sql.raw(RELEASE_ATTEMPT_STAGES.map((s) => `'${s}'`).join(', '))})`,
    ),
    verdictChk: check(
      'release_attempts_verdict_chk',
      sql`${t.verdict} IS NULL OR ${t.verdict} IN ('ok', 'failed', 'recorded')`,
    ),
    healthChk: check(
      'release_attempts_health_chk',
      sql`${t.health} IS NULL OR ${t.health} IN ('up', 'down')`,
    ),
  }),
);

export type ReleaseAttemptRow = InferSelectModel<typeof releaseAttempts>;

export const RELEASE_APPROVAL_DECISIONS = ['approved', 'returned'] as const;
export type ReleaseApprovalDecision = (typeof RELEASE_APPROVAL_DECISIONS)[number];

export const releaseApprovals = pgTable(
  'release_approvals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    runId: uuid('run_id')
      .notNull()
      .references(() => pipelineRuns.id, { onDelete: 'cascade' }),
    requestedByUser: uuid('requested_by_user')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    askedAs: text('asked_as').$type<ReleaseCutAs>().notNull().default('person'),
    requestedAt: timestamp('requested_at', { withTimezone: true }).notNull().defaultNow(),
    /** Null on a change-request release, whose evidence is its change requests' heads (REQ-63). */
    evidenceEnvironment: text('evidence_environment'),
    evidenceCommit: text('evidence_commit').notNull(),
    evidenceReading: text('evidence_reading').notNull(),
    note: text('note'),
    decision: text('decision').$type<ReleaseApprovalDecision>(),
    decidedByUser: uuid('decided_by_user').references(() => users.id, { onDelete: 'restrict' }),
    /**
     * A decider a project admin declared by chat identity, who holds no Forge account (REQ-90 BC-15):
     * the chat identity's account and the name the room showed at the decision, in place of a user.
     */
    decidedByChatAccount: uuid('decided_by_chat_account').references(
      () => chatTemporaryAccounts.id,
      { onDelete: 'restrict' },
    ),
    decidedByChatName: text('decided_by_chat_name'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    reason: text('reason'),
    /** The unproven criteria an approval carried by name, each with the approver's why (ISS-914); empty where none. */
    carried: jsonb('carried').$type<ReleaseCarriedCriterion[]>().notNull().default([]),
  },
  (t) => ({
    onePendingUq: uniqueIndex('release_approvals_one_pending_uq')
      .on(t.runId)
      .where(sql`${t.decision} IS NULL`),
    runIdx: index('release_approvals_run_idx').on(t.runId, t.requestedAt),
    projectIdx: index('release_approvals_project_idx').on(t.projectId, t.requestedAt),
    askedAsChk: check(
      'release_approvals_asked_as_chk',
      sql`${t.askedAs} IN ('person', 'automatic')`,
    ),
    decisionChk: check(
      'release_approvals_decision_chk',
      sql`${t.decision} IS NULL OR ${t.decision} IN ('approved', 'returned')`,
    ),
    decidedChk: check(
      'release_approvals_decided_chk',
      sql`(${t.decision} IS NULL) = (${t.decidedAt} IS NULL) AND (${t.decision} IS NULL) = (${t.decidedByUser} IS NULL AND ${t.decidedByChatAccount} IS NULL) AND (${t.decidedByUser} IS NULL OR ${t.decidedByChatAccount} IS NULL) AND (${t.decidedByChatAccount} IS NULL) = (${t.decidedByChatName} IS NULL)`,
    ),
    reasonChk: check(
      'release_approvals_reason_chk',
      sql`(${t.decision} IS NOT NULL OR ${t.reason} IS NULL) AND (${t.decision} IS DISTINCT FROM 'returned' OR ${t.reason} IS NOT NULL)`,
    ),
    commitChk: check('release_approvals_commit_chk', sql`${t.evidenceCommit} ~ '^[0-9a-f]{40}$'`),
  }),
);

export type ReleaseApprovalRow = InferSelectModel<typeof releaseApprovals>;

/**
 * A person's decision on a drafted release, keyed on its version (ISS-869): on a project that declares
 * no production no run is cut, so there is no request to decide, and a listed approver decides the
 * draft itself. `issue_ids` is the roster it was given on; the decision stands for that roster only.
 * It rests on no reading and names no commit (owner ruling release-is-the-agents-record).
 */
export const releaseDraftApprovals = pgTable(
  'release_draft_approvals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    version: text('version').notNull(),
    issueIds: jsonb('issue_ids').$type<string[]>().notNull(),
    decision: text('decision').$type<ReleaseApprovalDecision>().notNull(),
    /** Null where a decider declared by chat identity decided it (REQ-90 BC-15). */
    decidedByUser: uuid('decided_by_user').references(() => users.id, { onDelete: 'restrict' }),
    decidedByChatAccount: uuid('decided_by_chat_account').references(
      () => chatTemporaryAccounts.id,
      { onDelete: 'restrict' },
    ),
    decidedByChatName: text('decided_by_chat_name'),
    decidedAt: timestamp('decided_at', { withTimezone: true }).notNull().defaultNow(),
    reason: text('reason'),
  },
  (t) => ({
    versionIdx: index('release_draft_approvals_version_idx').on(
      t.projectId,
      t.version,
      t.decidedAt,
    ),
    decisionChk: check(
      'release_draft_approvals_decision_chk',
      sql`${t.decision} IN ('approved', 'returned')`,
    ),
    reasonChk: check(
      'release_draft_approvals_reason_chk',
      sql`${t.decision} <> 'returned' OR ${t.reason} IS NOT NULL`,
    ),
    deciderChk: check(
      'release_draft_approvals_decider_chk',
      sql`(${t.decidedByUser} IS NULL) <> (${t.decidedByChatAccount} IS NULL) AND (${t.decidedByChatAccount} IS NULL) = (${t.decidedByChatName} IS NULL)`,
    ),
  }),
);

export type ReleaseDraftApprovalRow = InferSelectModel<typeof releaseDraftApprovals>;

/**
 * A hold on a drafted release (ISS-2156, ISS-2262): a draft has no run for `metadata.standing` to
 * carry, so its hold is kept here, one standing per project. It survives a change of the draft's
 * version; `issue_ids` is the roster it was given on, so a later joiner can be named.
 */
export const releaseDraftHolds = pgTable(
  'release_draft_holds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    act: text('act').notNull(),
    why: text('why').notNull(),
    until: timestamp('until', { withTimezone: true }),
    condition: text('condition'),
    issueIds: jsonb('issue_ids').$type<string[]>().notNull(),
    heldByUser: uuid('held_by_user')
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    heldAt: timestamp('held_at', { withTimezone: true }).notNull().defaultNow(),
    liftedByUser: uuid('lifted_by_user').references(() => users.id, { onDelete: 'restrict' }),
    liftedWhy: text('lifted_why'),
    liftedAt: timestamp('lifted_at', { withTimezone: true }),
  },
  (t) => ({
    oneStandingUq: uniqueIndex('release_draft_holds_standing_uq')
      .on(t.projectId)
      .where(sql`${t.liftedAt} IS NULL`),
    boundChk: check(
      'release_draft_holds_bound_chk',
      sql`(${t.until} IS NULL) <> (${t.condition} IS NULL)`,
    ),
  }),
);

/**
 * Why the automatic release is not taking an issue waiting at its gate. One standing row per
 * issue (`cleared_at IS NULL`); a changed reason clears the standing row and adds its successor,
 * so the rows are the history of what held it.
 */
export const releaseHolds = pgTable(
  'release_holds',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    issueId: uuid('issue_id')
      .notNull()
      .references(() => issues.id, { onDelete: 'cascade' }),
    code: text('code').notNull(),
    reason: text('reason').notNull(),
    owes: text('owes', { enum: RELEASE_HOLD_OWERS }).notNull(),
    waitingFor: text('waiting_for').notNull(),
    heldAt: timestamp('held_at', { withTimezone: true }).notNull().defaultNow(),
    clearedAt: timestamp('cleared_at', { withTimezone: true }),
  },
  (t) => ({
    owesChk: check(
      'release_holds_owes_chk',
      sql`${t.owes} IN (${sql.raw(RELEASE_HOLD_OWERS.map((o) => `'${o}'`).join(', '))})`,
    ),
    standingUq: uniqueIndex('release_holds_standing_uq')
      .on(t.issueId)
      .where(sql`cleared_at IS NULL`),
    projectIdx: index('release_holds_project_idx')
      .on(t.projectId, t.heldAt)
      .where(sql`cleared_at IS NULL`),
  }),
);

export type ReleaseHoldRow = InferSelectModel<typeof releaseHolds>;
