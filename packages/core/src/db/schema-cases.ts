// The case conversation record (ISS-1536, REQ-110): one need, talked through inside Forge by the
// seats it names. `cases` is the need and its state; `case_participants` its seats (a role, and the
// project the seat acts for); `case_messages` its ordered log. Owned by the `cases` module, the only
// one that writes them. Split out of `schema.ts` for size, like `schema-boxes.ts`.

import {
  CASE_MOVES,
  CASE_ROLES,
  CASE_STATES,
  type CaseOption,
  type CaseRole,
} from '@forge/contracts/cases';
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
import { users } from './schema-auth.js';
import { projects } from './schema-projects.js';

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

/**
 * A case: one need. `state` is open, waiting (on the seat `waiting_on_role` / `waiting_on_project_id`,
 * both set exactly while it waits) or resolved (terminal, with its `outcome`). `last_seq` numbers the
 * log under the case's lock. The follow-up time is whoever holds the case's next look.
 */
export const cases = pgTable(
  'cases',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    state: text('state', { enum: CASE_STATES }).notNull().default('open'),
    waitingOnRole: text('waiting_on_role', { enum: CASE_ROLES }).$type<CaseRole>(),
    waitingOnProjectId: uuid('waiting_on_project_id').references(() => projects.id, {
      onDelete: 'cascade',
    }),
    followUpAt: timestamp('follow_up_at', { withTimezone: true }),
    /** When core woke the holder for the follow-up time now on the row; cleared whenever a new time is set. */
    followUpWokenAt: timestamp('follow_up_woken_at', { withTimezone: true }),
    outcome: text('outcome'),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    openedByRole: text('opened_by_role', { enum: CASE_ROLES }).notNull().$type<CaseRole>(),
    lastSeq: integer('last_seq').notNull().default(0),
    orderId: uuid('server_command_id'),
    /** The member's room message the case was opened from (ISS-2391): all three, or none. */
    originRid: text('origin_rid'),
    originThread: text('origin_thread'),
    originMessageId: text('origin_message_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    projectIdx: index('cases_project_state_idx').on(t.projectId, t.state, t.updatedAt),
    orderIdx: index('cases_order_open_idx')
      .on(t.orderId)
      .where(sql`server_command_id IS NOT NULL AND state <> 'resolved'`),
    followUpIdx: index('cases_follow_up_idx')
      .on(t.followUpAt)
      .where(sql`follow_up_at IS NOT NULL AND state <> 'resolved'`),
    originChk: check(
      'cases_origin_chk',
      sql`num_nonnulls(${t.originRid}, ${t.originThread}, ${t.originMessageId}) IN (0, 3)`,
    ),
    stateChk: check('cases_state_chk', sql`${t.state} IN (${inList(CASE_STATES)})`),
    waitingChk: check(
      'cases_waiting_chk',
      sql`(${t.state} = 'waiting') = (${t.waitingOnRole} IS NOT NULL AND ${t.waitingOnProjectId} IS NOT NULL)
        AND (${t.waitingOnRole} IS NULL) = (${t.waitingOnProjectId} IS NULL)`,
    ),
    resolvedChk: check(
      'cases_resolved_chk',
      sql`(${t.state} = 'resolved') = (${t.outcome} IS NOT NULL AND ${t.resolvedAt} IS NOT NULL)
        AND (${t.state} <> 'resolved' OR ${t.followUpAt} IS NULL)`,
    ),
  }),
);

/** A seat of a case: one per role and project, so a seat is named by the two. */
export const caseParticipants = pgTable(
  'case_participants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    caseId: uuid('case_id')
      .notNull()
      .references(() => cases.id, { onDelete: 'cascade' }),
    role: text('role', { enum: CASE_ROLES }).notNull().$type<CaseRole>(),
    /** The project the seat acts for: the case's own, or a peer master's. */
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    joinedAt: timestamp('joined_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    seatUq: uniqueIndex('case_participants_seat_uq').on(t.caseId, t.role, t.projectId),
    roleChk: check('case_participants_role_chk', sql`${t.role} IN (${inList(CASE_ROLES)})`),
  }),
);

/** One entry of a case's log, numbered from 1 under the case's lock. */
export const caseMessages = pgTable(
  'case_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    caseId: uuid('case_id')
      .notNull()
      .references(() => cases.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    authorRole: text('author_role', { enum: CASE_ROLES }).notNull().$type<CaseRole>(),
    authorProjectId: uuid('author_project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    authorUserId: uuid('author_user_id').references(() => users.id, { onDelete: 'set null' }),
    move: text('move', { enum: CASE_MOVES }).notNull(),
    body: text('body').notNull(),
    options: jsonb('options').$type<CaseOption[]>(),
    recommendation: text('recommendation'),
    evidence: text('evidence'),
    reason: text('reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    seqUq: uniqueIndex('case_messages_seq_uq').on(t.caseId, t.seq),
    moveChk: check('case_messages_move_chk', sql`${t.move} IN (${inList(CASE_MOVES)})`),
    evidenceChk: check(
      'case_messages_evidence_chk',
      sql`(${t.move} IN ('overtaken', 'withdrawn')) = (${t.evidence} IS NOT NULL)`,
    ),
    reasonChk: check(
      'case_messages_reason_chk',
      sql`(${t.move} = 'withdrawn') = (${t.reason} IS NOT NULL)`,
    ),
  }),
);

export type CaseRow = typeof cases.$inferSelect;
export type CaseParticipantRow = typeof caseParticipants.$inferSelect;
export type CaseMessageRow = typeof caseMessages.$inferSelect;
