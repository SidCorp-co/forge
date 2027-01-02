import { TIER_ACTS } from '@forge/contracts/tiers';
import { sql } from 'drizzle-orm';
import { check, index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './schema-auth.js';
import { projects } from './schema-projects.js';

/**
 * A person's word in a Forge-bound room that approves one act on one resource where the project's
 * own tier policy chooses approval (ISS-2418 c4), recorded by an agent of the project citing the
 * message. It holds the message's id, never its text. It answers one held act (`held_act_id`) and
 * admits it once: `used_at` is set by the act it admitted.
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
    usedAt: timestamp('used_at', { withTimezone: true }),
    heldActId: uuid('held_act_id').references(() => tierHeldActs.id, { onDelete: 'cascade' }),
  },
  (t) => ({
    projectIdx: index('tier_approvals_project_idx').on(t.projectId, t.resourceName, t.act),
    actChk: check('tier_approvals_act_chk', sql`${t.act} IN ('read', 'write', 'configure')`),
  }),
);

/**
 * An agent's act the project's own tier policy held for a person's word (ISS-2418 c4): what a word
 * in the room answers. A word written before the act was held answers nothing. It names every
 * resource the act was checked on (a variable and its environment, a profile and its secret), and a
 * held server order names that order (`ref`), so a word answers that act and no other.
 */
export const tierHeldActs = pgTable(
  'tier_held_acts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    act: text('act', { enum: TIER_ACTS }).notNull(),
    resources: jsonb('resources').$type<{ kind: string; name: string }[]>().notNull(),
    door: text('door'),
    /** The held server order's id, where the act held is one. */
    ref: uuid('ref'),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    projectIdx: index('tier_held_acts_project_idx').on(t.projectId, t.act, t.at),
    actChk: check('tier_held_acts_act_chk', sql`${t.act} IN ('read', 'write', 'configure')`),
  }),
);
