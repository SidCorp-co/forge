import { sql } from 'drizzle-orm';
import { check, index, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './schema-auth.js';
import { projects } from './schema-projects.js';

/**
 * A change to a project's document made on a stated reason (ISS-1487): the revision it wrote, the
 * account, the places of the settings it changed and the reason, which for an owner's word from a room
 * quotes his message. Insert-only (trigger `project_config_changes_guard_trg`); a row goes only with its
 * project. A write that gives no reason (the page's PUT) leaves no row here.
 */
export const projectConfigChanges = pgTable(
  'project_config_changes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    configRevision: integer('config_revision').notNull(),
    actorUserId: uuid('actor_user_id').references(() => users.id, { onDelete: 'restrict' }),
    paths: jsonb('paths').$type<string[]>().notNull(),
    reason: text('reason').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    projectIdx: index('project_config_changes_project_idx').on(t.projectId, t.createdAt),
    reasonChk: check('project_config_changes_reason_chk', sql`length(btrim(${t.reason})) > 0`),
  }),
);
