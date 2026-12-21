// A member's decisions in a room, kept with a stable key (ISS-1885), beside the support record
// (`schema-support.ts`), split out to hold that file's length.

import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './schema-auth.js';
import { feedback } from './schema-feedback.js';
import { issues } from './schema-issues.js';
import { projects } from './schema-projects.js';
import { agentQuestions } from './schema-questions.js';
import { requirements } from './schema-requirements.js';

/**
 * What a member decided in a room, kept with a stable key on the feedback or issue it is about (ISS-1885,
 * roto 2026-12-18). Insert-only: a reconsideration is a new row naming the one it supersedes, so the old
 * value stands until then. Read into the plan, build and judge of the issues the item became, so a judge
 * facing an older spec applies the recorded answer instead of asking again.
 */
export const supportRoomDecisions = pgTable(
  'support_room_decisions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    feedbackId: uuid('feedback_id').references(() => feedback.id, { onDelete: 'cascade' }),
    issueId: uuid('issue_id').references(() => issues.id, { onDelete: 'cascade' }),
    /** A requirement a question stands on (ISS-1985): the decision is recorded there when no issue or feedback holds it. */
    requirementId: uuid('requirement_id').references(() => requirements.id, {
      onDelete: 'cascade',
    }),
    key: text('key').notNull(),
    value: text('value').notNull(),
    /** Who decided: the member's name as the room shows it. */
    decidedBy: text('decided_by').notNull(),
    /** The room message that carries the answer: `rid/messageId`. */
    messageRef: text('message_ref'),
    /** The question this decision answers (ISS-1985): an answer cites a decision only for the question it names. */
    questionId: uuid('question_id').references(() => agentQuestions.id, { onDelete: 'set null' }),
    supersedesId: uuid('supersedes_id'),
    /** What changed, where this row supersedes one. */
    changed: text('changed'),
    recordedBy: uuid('recorded_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    itemIdx: index('support_room_decisions_item_idx').on(t.feedbackId, t.issueId, t.key),
    oneItemChk: check(
      'support_room_decisions_one_item_chk',
      sql`num_nonnulls(${t.feedbackId}, ${t.issueId}, ${t.requirementId}) = 1 OR (num_nonnulls(${t.feedbackId}, ${t.issueId}, ${t.requirementId}) = 0 AND ${t.questionId} IS NOT NULL)`,
    ),
  }),
);
