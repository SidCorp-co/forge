import { TIER_ACTS } from '@forge/contracts/tiers';
import { sql } from 'drizzle-orm';
import { check, index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './schema-auth.js';
import { projects } from './schema-projects.js';

// ISS-2418 c4: a person's word in a room answers one held act, once; it keeps the message id, never its text.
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
    ref: uuid('ref'),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    projectIdx: index('tier_held_acts_project_idx').on(t.projectId, t.act, t.at),
    actChk: check('tier_held_acts_act_chk', sql`${t.act} IN ('read', 'write', 'configure')`),
  }),
);
