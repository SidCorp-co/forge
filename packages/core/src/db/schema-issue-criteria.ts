// ISS-55 — an issue's acceptance criteria and the verdicts on them are rows, not comment prose.
// `issue_criteria` holds one row per criterion (its number is what a verdict names); a reworded or
// removed criterion is retired, never deleted, so the verdicts on it stay readable, and one that only
// moved keeps its row at its new number (ISS-567, `issues/criteria/match.ts`).
// `criterion_verdicts` is insert-only: the latest row per criterion is what the
// `awaiting_release` gate reads (`issues/criteria/store.ts:listCriteria`). `criterion_probes` is
// insert-only too: each kept probe of a criterion, the newest being the one a verdict that sends none
// rests on (ISS-469).

import { PROBE_KINDS, PROBE_LIMITS } from '@forge/contracts/criterion-probes';
import { CRITERION_JUDGES } from '@forge/contracts/issue-design';
import { INTEGRATION_PROOFS } from '@forge/contracts/release-page';
import {
  type StorefrontDraftPart,
  VERDICT_CORROBORATIONS,
  VERDICT_IDENTITY_KINDS,
  VERDICT_VALUES,
} from '@forge/contracts/verdict-identity';
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { activityLog } from './schema-activity.js';
import { agentSessions } from './schema-agent-sessions.js';
import { users } from './schema-auth.js';
import { comments } from './schema-comments.js';
import { issueAttachments, issues } from './schema-issues.js';
import { criterionTitleCheck, requirementCriteria, requirements } from './schema-requirements.js';
import { projectWorkflows } from './schema-workflows.js';

export const issueCriteria = pgTable(
  'issue_criteria',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    issueId: uuid('issue_id')
      .notNull()
      .references(() => issues.id, { onDelete: 'cascade' }),
    /** The number a verdict names (`criterion: 3`); a renumber moves it, the row and its verdicts stay. */
    n: integer('n').notNull(),
    statement: text('statement').notNull(),
    /** A short title a row shows, at most eight words (0634, ISS-1131); null shows the first clause. */
    title: text('title'),
    position: integer('position').notNull(),
    /** The requirement criterion (BC-n wording, ISS-57) this issue criterion proves, if any. */
    requirementCriterionId: uuid('requirement_criterion_id'),
    retiredAt: timestamp('retired_at', { withTimezone: true }),
    /** Where the close that retired it moved it, as a criterion it did not meet (0619): its row on
     *  the issue that took it on. */
    movedToCriterionId: uuid('moved_to_criterion_id'),
    /** Where the close that retired it moved it: the requirement, holding it through the BC it traces. */
    movedToRequirementId: uuid('moved_to_requirement_id'),
    /** Why the close that retired it accepted it as missed: its only gap a timing already past (REQ-151). */
    acceptedMissedReason: text('accepted_missed_reason'),
    acceptedMissedBy: uuid('accepted_missed_by'),
    acceptedMissedAt: timestamp('accepted_missed_at', { withTimezone: true }),
    /** The moment its timing passed, as the close named it. */
    timingPassedAt: timestamp('timing_passed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    requirementFk: foreignKey({
      name: 'issue_criteria_requirement_criterion_fk',
      columns: [t.requirementCriterionId],
      foreignColumns: [requirementCriteria.id],
    }).onDelete('restrict'),
    movedToCriterionFk: foreignKey({
      name: 'issue_criteria_moved_to_criterion_fk',
      columns: [t.movedToCriterionId],
      foreignColumns: [t.id],
    }).onDelete('set null'),
    movedToRequirementFk: foreignKey({
      name: 'issue_criteria_moved_to_requirement_fk',
      columns: [t.movedToRequirementId],
      foreignColumns: [requirements.id],
    }).onDelete('restrict'),
    movedChk: check(
      'issue_criteria_moved_chk',
      sql`(${t.movedToCriterionId} IS NULL AND ${t.movedToRequirementId} IS NULL) OR (${t.retiredAt} IS NOT NULL AND (${t.movedToCriterionId} IS NULL OR ${t.movedToRequirementId} IS NULL))`,
    ),
    acceptedMissedChk: check(
      'issue_criteria_accepted_missed_chk',
      sql`${t.acceptedMissedReason} IS NULL OR (${t.retiredAt} IS NOT NULL AND ${t.acceptedMissedAt} IS NOT NULL AND ${t.timingPassedAt} IS NOT NULL AND ${t.movedToCriterionId} IS NULL AND ${t.movedToRequirementId} IS NULL AND ${t.acceptedMissedReason} ~ '[^[:space:]]')`,
    ),
    nChk: check('issue_criteria_n_chk', sql`${t.n} >= 1`),
    titleChk: check('issue_criteria_title_chk', criterionTitleCheck(t.title)),
    statementChk: check('issue_criteria_statement_chk', sql`${t.statement} ~ '[^[:space:]]'`),
    liveNUq: uniqueIndex('issue_criteria_live_n_uq')
      .on(t.issueId, t.n)
      .where(sql`retired_at IS NULL`),
    issueIdx: index('issue_criteria_issue_idx').on(t.issueId, t.position),
    requirementCriterionIdx: index('issue_criteria_requirement_criterion_idx')
      .on(t.requirementCriterionId)
      .where(sql`retired_at IS NULL AND requirement_criterion_id IS NOT NULL`),
  }),
);

/** pass/fail/skipped, plus `short`: forge-plugin's "met short of its wording, judged not to block". */
export const verdictValues = VERDICT_VALUES;
export type VerdictValue = (typeof verdictValues)[number];

/** `commit_unresolved` exists only on backfilled rows (`backfilled = true`), never on a new one. */
export const verdictIdentityKinds = VERDICT_IDENTITY_KINDS;
export type VerdictIdentityKind = (typeof verdictIdentityKinds)[number];

const quoted = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

// A probe kept on a criterion (REQ-36 BC-6; ISS-469): `spec` is the probe as the verdict door
// validated it (`@forge/contracts/criterion-probes`), never a credential. The guard trigger holds the
// criterion to its issue, and a verdict to a probe of its own criterion.
export const criterionProbes = pgTable(
  'criterion_probes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    criterionId: uuid('criterion_id')
      .notNull()
      .references(() => issueCriteria.id, { onDelete: 'cascade' }),
    issueId: uuid('issue_id')
      .notNull()
      .references(() => issues.id, { onDelete: 'cascade' }),
    kind: text('kind', { enum: PROBE_KINDS }).notNull(),
    spec: jsonb('spec').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    kindChk: check('criterion_probes_kind_chk', sql`${t.kind} IN (${quoted(PROBE_KINDS)})`),
    specChk: check(
      'criterion_probes_spec_chk',
      sql`jsonb_typeof(${t.spec}) = 'object' AND ${t.spec}->>'kind' = ${t.kind} AND octet_length(${t.spec}::text) <= ${sql.raw(String(PROBE_LIMITS.stored))}`,
    ),
    keptIdx: index('criterion_probes_kept_idx').on(t.criterionId, t.createdAt),
    issueIdx: index('criterion_probes_issue_idx').on(t.issueId),
  }),
);

export const criterionVerdicts = pgTable(
  'criterion_verdicts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    criterionId: uuid('criterion_id')
      .notNull()
      .references(() => issueCriteria.id, { onDelete: 'cascade' }),
    issueId: uuid('issue_id')
      .notNull()
      .references(() => issues.id, { onDelete: 'cascade' }),
    verdict: text('verdict', { enum: verdictValues }).notNull(),
    reason: text('reason'),
    identityKind: text('identity_kind', { enum: verdictIdentityKinds }),
    commitSha: text('commit_sha'),
    runtimeRef: text('runtime_ref'),
    designWorkflowId: uuid('design_workflow_id').references(() => projectWorkflows.id, {
      onDelete: 'restrict',
    }),
    designRevision: integer('design_revision'),
    contractRef: text('contract_ref'),
    contractVersion: text('contract_version'),
    /**
     * The release a `release` verdict was judged on, as its project recorded it shipped (0584,
     * ISS-900): where production names no commit it serves, a verdict names the version instead.
     */
    releaseVersion: text('release_version'),
    /** Every workflow draft a storefront_draft verdict was judged on, in the order written (0514). */
    storefrontDrafts: jsonb('storefront_drafts').$type<StorefrontDraftPart[]>(),
    storefrontEnvironment: text('storefront_environment'),
    corroboration: text('corroboration', { enum: VERDICT_CORROBORATIONS }),
    corroborationNote: text('corroboration_note'),
    evidence: text('evidence').array().notNull().default(sql`'{}'::text[]`),
    /** The repository path prefixes the criterion rests on, as the verdict declared them (ISS-845):
     *  a pass carried to a later landing does not carry where what changed between falls under one. */
    covers: text('covers').array(),
    authorUserId: uuid('author_user_id').references(() => users.id, { onDelete: 'set null' }),
    authorDeviceId: uuid('author_device_id'),
    authorAgency: text('author_agency', { enum: ['human', 'agent'] }).notNull(),
    /** The comment whose `forge-record: verdict` fence this row was read from (dual path). */
    commentId: uuid('comment_id').references(() => comments.id, { onDelete: 'set null' }),
    backfilled: boolean('backfilled').notNull().default(false),
    /** QA's judgement of the running build, or the review's (0487); null on older rows. */
    judge: text('judge', { enum: CRITERION_JUDGES }),
    /** The kept probe this verdict rests on: sent with it, or the criterion's newest (ISS-469). */
    probeId: uuid('probe_id').references(() => criterionProbes.id, { onDelete: 'restrict' }),
    /** The run session that recorded it: the `run` the call named, else the one holding the issue's
     * lease on the caller's box; null where neither, and on rows before 0528 (`issues/built-by.ts`). */
    runSessionId: uuid('run_session_id').references(() => agentSessions.id, {
      onDelete: 'set null',
    }),
    /** The owner's `decision` record on this issue a commit pass names as accepting its proof (0651,
     *  REQ-36 BC-22): a release reads it accepted, never proven. Null on every other verdict. */
    acceptedOn: uuid('accepted_on').references(() => activityLog.id),
    /** The attachments the judge marked as its issue's line on the release page (0683, ISS-1308):
     *  a desktop and a phone frame, the still a clip opens on, and the clip's length as recorded. */
    visualDesktopId: uuid('visual_desktop_id').references(() => issueAttachments.id, {
      onDelete: 'set null',
    }),
    visualPhoneId: uuid('visual_phone_id').references(() => issueAttachments.id, {
      onDelete: 'set null',
    }),
    visualStillId: uuid('visual_still_id').references(() => issueAttachments.id, {
      onDelete: 'set null',
    }),
    visualSeconds: integer('visual_seconds'),
    /** Why a judgement of an observable criterion cites no clip (REQ-40 BC-4), kept as a column since 0683. */
    withoutClip: text('without_clip'),
    /** How the criterion's call to an outside provider was proven, as the judge said (0689, ISS-1329):
     *  `live` against the provider or its test account, `simulated` against a mock; null where unsaid. */
    integrationProof: text('integration_proof', { enum: INTEGRATION_PROOFS }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    judgeChk: check(
      'criterion_verdicts_judge_chk',
      sql`${t.judge} IS NULL OR ${t.judge} IN ('qa', 'review')`,
    ),
    verdictChk: check(
      'criterion_verdicts_verdict_chk',
      sql`${t.verdict} IN ('pass', 'short', 'fail', 'skipped')`,
    ),
    skippedReasonChk: check(
      'criterion_verdicts_skipped_reason_chk',
      sql`${t.verdict} <> 'skipped' OR coalesce(${t.reason}, '') ~ '[^[:space:]]'`,
    ),
    earnedIdentityChk: check(
      'criterion_verdicts_earned_identity_chk',
      sql`${t.verdict} NOT IN ('pass', 'short') OR ${t.identityKind} IS NOT NULL`,
    ),
    identityChk: check(
      'criterion_verdicts_identity_chk',
      sql`(${t.identityKind} IS NULL AND ${t.commitSha} IS NULL AND ${t.runtimeRef} IS NULL AND ${t.designWorkflowId} IS NULL AND ${t.designRevision} IS NULL AND ${t.contractRef} IS NULL AND ${t.contractVersion} IS NULL)
        OR (${t.identityKind} = 'commit' AND ${t.commitSha} ~ '^[0-9a-f]{40}$' AND ${t.runtimeRef} IS NULL AND ${t.designWorkflowId} IS NULL AND ${t.designRevision} IS NULL AND ${t.contractRef} IS NULL AND ${t.contractVersion} IS NULL)
        OR (${t.identityKind} = 'commit_unresolved' AND ${t.backfilled} AND ${t.commitSha} ~ '^[0-9a-f]{7,39}$' AND ${t.runtimeRef} IS NULL AND ${t.designWorkflowId} IS NULL AND ${t.designRevision} IS NULL AND ${t.contractRef} IS NULL AND ${t.contractVersion} IS NULL)
        OR (${t.identityKind} = 'runtime' AND ${t.runtimeRef} ~ '^[0-9a-f]{40,64}$' AND ${t.commitSha} IS NULL AND ${t.designWorkflowId} IS NULL AND ${t.designRevision} IS NULL AND ${t.contractRef} IS NULL AND ${t.contractVersion} IS NULL)
        OR (${t.identityKind} = 'design' AND ${t.designWorkflowId} IS NOT NULL AND ${t.designRevision} >= 1 AND ${t.commitSha} IS NULL AND ${t.runtimeRef} IS NULL AND ${t.contractRef} IS NULL AND ${t.contractVersion} IS NULL)
        OR (${t.identityKind} = 'contract' AND ${t.contractRef} ~ '[^[:space:]]' AND ${t.contractVersion} ~ '[^[:space:]]' AND ${t.commitSha} IS NULL AND ${t.runtimeRef} IS NULL AND ${t.designWorkflowId} IS NULL AND ${t.designRevision} IS NULL)
        OR (${t.identityKind} = 'storefront_draft' AND ${t.commitSha} IS NULL AND ${t.runtimeRef} IS NULL AND ${t.designWorkflowId} IS NULL AND ${t.designRevision} IS NULL AND ${t.contractRef} IS NULL AND ${t.contractVersion} IS NULL)
        OR (${t.identityKind} = 'release' AND ${t.commitSha} IS NULL AND ${t.runtimeRef} IS NULL AND ${t.designWorkflowId} IS NULL AND ${t.designRevision} IS NULL AND ${t.contractRef} IS NULL AND ${t.contractVersion} IS NULL)`,
    ),
    // a release verdict names its version, as the record stores one (`version-store.ts:givenReleaseVersion`); no other names one
    releaseChk: check(
      'criterion_verdicts_release_chk',
      sql`(${t.identityKind} = 'release' AND coalesce(${t.releaseVersion}, '') ~ '^[0-9]{1,9}\\.[0-9]{1,9}\\.[0-9]{1,9}(-[a-z][a-z0-9]{0,15}\\.[0-9]{1,9})?$')
        OR (${t.identityKind} IS DISTINCT FROM 'release' AND ${t.releaseVersion} IS NULL)`,
    ),
    storefrontChk: check(
      'criterion_verdicts_storefront_chk',
      sql`(${t.identityKind} = 'storefront_draft' AND forge_storefront_drafts_well_formed(${t.storefrontDrafts}) AND coalesce(${t.storefrontEnvironment}, '') ~ '^[a-z][a-z0-9-]{0,62}$' AND coalesce(${t.corroboration}, '') IN ('corroborated', 'uncorroborated') AND (${t.corroboration} = 'corroborated' OR coalesce(${t.corroborationNote}, '') ~ '[^[:space:]]'))
        OR (${t.identityKind} IS DISTINCT FROM 'storefront_draft' AND ${t.storefrontDrafts} IS NULL AND ${t.storefrontEnvironment} IS NULL AND ${t.corroboration} IS NULL AND ${t.corroborationNote} IS NULL)`,
    ),
    // only a commit pass is accepted on a decision (`verdict-acceptance.ts`), so no other row names one
    acceptedChk: check(
      'criterion_verdicts_accepted_chk',
      sql`${t.acceptedOn} IS NULL OR (${t.verdict} = 'pass' AND ${t.identityKind} = 'commit')`,
    ),
    visualSecondsChk: check(
      'criterion_verdicts_visual_seconds_chk',
      sql`${t.visualSeconds} IS NULL OR (${t.visualSeconds} >= 1 AND ${t.visualSeconds} <= 3600)`,
    ),
    integrationProofChk: check(
      'criterion_verdicts_integration_proof_chk',
      sql`${t.integrationProof} IS NULL OR ${t.integrationProof} IN ('live', 'simulated')`,
    ),
    coversChk: check(
      'criterion_verdicts_covers_chk',
      sql`${t.covers} IS NULL OR cardinality(${t.covers}) >= 1`,
    ),
    latestIdx: index('criterion_verdicts_latest_idx').on(t.criterionId, t.createdAt),
    issueIdx: index('criterion_verdicts_issue_idx').on(t.issueId),
    // whether an issue's criteria name a design at all, before any newest verdict is read (0631)
    designIssueIdx: index('criterion_verdicts_design_issue_idx')
      .on(t.issueId)
      .where(sql`${t.identityKind} = 'design'`),
  }),
);

export type IssueCriterionRow = typeof issueCriteria.$inferSelect;
export type CriterionVerdictRow = typeof criterionVerdicts.$inferSelect;
export type CriterionProbeRow = typeof criterionProbes.$inferSelect;
