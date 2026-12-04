// ISS-1534 / ISS-1540 (owner ruling 2026-12-04), owned by the `support` domain beside its replay rows
// (`schema-support-replay.ts`): what the semantic judge of the room agent's replies keeps. A verdict row
// holds a verdict and a short reason per test and never a reply's words; the labels are the owner's, per
// reply and test; a calibration run is the judge's measured agreement with those labels, accepted (or
// not) by the owner (`support/judge/`).

import { sql } from 'drizzle-orm';
import {
  check,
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

const TESTS_SQL = `'answer_first', 'only_what_needed', 'visual_when_explaining', 'plain_language'`;

/** One row per reply the judge read: its readings per test. */
export const supportSemanticVerdicts = pgTable(
  'support_semantic_verdicts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    replyActionId: uuid('reply_action_id').notNull(),
    room: text('room').notNull(),
    repliedAt: timestamp('replied_at', { withTimezone: true }).notNull(),
    verdicts: jsonb('verdicts').notNull(),
    /** The version of the judge text that read the reply (`semantic-judge.ts:judgeTextVersion`). */
    textVersion: text('text_version').notNull().default('legacy'),
    model: text('model').notNull(),
    judgedAt: timestamp('judged_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    replyUq: uniqueIndex('support_semantic_verdicts_reply_version_uq').on(
      t.replyActionId,
      t.textVersion,
    ),
    projectIdx: index('support_semantic_verdicts_project_idx').on(t.projectId, t.repliedAt),
  }),
);

/** The owner's verdict on one reply for one test: the sample a calibration is measured on. */
export const supportJudgeLabels = pgTable(
  'support_judge_labels',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    replyActionId: uuid('reply_action_id').notNull(),
    test: text('test').notNull(),
    ownerVerdict: text('owner_verdict').notNull(),
    labelledBy: text('labelled_by').notNull(),
    labelledAt: timestamp('labelled_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    replyTestUq: uniqueIndex('support_judge_labels_reply_test_uq').on(t.replyActionId, t.test),
    projectIdx: index('support_judge_labels_project_idx').on(t.projectId),
    testChk: check('support_judge_labels_test_chk', sql`${t.test} IN (${sql.raw(TESTS_SQL)})`),
    verdictChk: check(
      'support_judge_labels_verdict_chk',
      sql`${t.ownerVerdict} IN ('pass', 'fail')`,
    ),
  }),
);

/** One measured agreement of the judge with the owner's labels; reopening needs the latest one accepted. */
export const supportJudgeCalibrations = pgTable(
  'support_judge_calibrations',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    agreement: jsonb('agreement').notNull(),
    /** The whole-reply agreement (any test fail = fail); null on a run made before it was kept. */
    wholeAgreement: jsonb('whole_agreement'),
    /** The judge text version the run measured. */
    textVersion: text('text_version').notNull().default('legacy'),
    samples: integer('samples').notNull(),
    computedAt: timestamp('computed_at', { withTimezone: true }).notNull().defaultNow(),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    acceptedBy: text('accepted_by'),
  },
  (t) => ({
    projectIdx: index('support_judge_calibrations_project_idx').on(t.projectId, t.computedAt),
    acceptChk: check(
      'support_judge_calibrations_accept_chk',
      sql`(${t.acceptedAt} IS NULL) = (${t.acceptedBy} IS NULL)`,
    ),
  }),
);
