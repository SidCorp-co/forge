import { TIER_ACTS } from '@forge/contracts/tiers';
import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './schema-auth.js';
import { projects } from './schema-projects.js';

/**
 * A person's word in a Forge-bound room that approves one act on one resource where the project's
 * own tier policy chooses approval (ISS-2418 c4), recorded by an agent of the project citing the
 * message. It holds the message's id, never its text.
 */
export const tierApprovals = pgTable(
  'tier_approvals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    act: text('act', { enum: TIER_ACTS }).notNull(),
    resourceKind: text('resource_kind').notNull(),
    resourceName: text('resource_name').notNull(),
    approvedBy: uuid('approved_by')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    recordedBy: uuid('recorded_by').references(() => users.id, { onDelete: 'set null' }),
    tokenId: uuid('token_id'),
    rid: text('rid').notNull(),
    thread: text('thread').notNull(),
    messageId: text('message_id').notNull(),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => ({
    projectIdx: index('tier_approvals_project_idx').on(t.projectId, t.resourceName, t.act),
    actChk: check('tier_approvals_act_chk', sql`${t.act} IN ('read', 'write', 'configure')`),
  }),
);
