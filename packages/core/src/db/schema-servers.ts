import { SERVER_ENVIRONMENTS, SERVER_KINDS } from '@forge/contracts/servers';
import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { users } from './schema-auth.js';
import { projects } from './schema-projects.js';

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

/**
 * A machine a project owns (ISS-1847, REQ-126): the one source of what servers exist, which project
 * and environment each belongs to, and who holds it. A row carries no secret and no address a key
 * could open: the key lives on the infra agent's host, so a read of this table leaks nothing to run
 * a command with.
 */
export const servers = pgTable(
  'servers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    /** The lower-case name a command addresses it by; unique over every project, so a name never reads as two machines. */
    name: text('name').notNull(),
    role: text('role').notNull(),
    kind: text('kind', { enum: SERVER_KINDS }).notNull(),
    environment: text('environment', { enum: SERVER_ENVIRONMENTS }).notNull(),
    holderId: uuid('holder_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    nameUq: uniqueIndex('servers_name_uq').on(t.name),
    projectIdx: index('servers_project_idx').on(t.projectId, t.name),
    kindChk: check('servers_kind_chk', sql`${t.kind} IN (${inList(SERVER_KINDS)})`),
    environmentChk: check(
      'servers_environment_chk',
      sql`${t.environment} IN (${inList(SERVER_ENVIRONMENTS)})`,
    ),
  }),
);
