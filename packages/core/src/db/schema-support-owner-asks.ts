// ISS-1855 (REQ-130 BC-4), owned by the `support` domain beside its rooms (`schema-support.ts`): the
// record of what the owner asked an agent in a room or a DM, kept the moment an agent takes it, with
// who carries it and when it falls due. The owner's daily summary reads it: an ask past its due with no
// update since, or one the day carried, shows there. A row is the agent's own account of the ask, in
// its words; core keeps it and refuses by name where the record cannot stand, and moves nothing else.

import { sql } from 'drizzle-orm';
import { check, index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './schema-auth.js';
import { issues } from './schema-issues.js';
import { projects } from './schema-projects.js';

export const OWNER_ASK_STATUSES = ['open', 'done', 'dropped'] as const;

export interface OwnerAskWhatCorrection {
  before: string;
  by: string | null;
  why: string;
  at: string;
}
export type OwnerAskStatus = (typeof OWNER_ASK_STATUSES)[number];

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

export const supportOwnerAsks = pgTable(
  'support_owner_asks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    /** Who asked, as the room or the DM names them. */
    askedBy: text('asked_by').notNull(),
    /** Where it was said: a room and thread, or a DM, in the agent's words. */
    source: text('source'),
    /** What was asked, in the agent's words; each replaced one is kept below (ISS-2433). */
    what: text('what').notNull(),
    whatCorrections: jsonb('what_corrections')
      .$type<OwnerAskWhatCorrection[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** Who carries it: the agent or role that took the ask, which the summary names. */
    carriedBy: text('carried_by').notNull(),
    /** The account the record was written with. */
    takenBy: uuid('taken_by').references(() => users.id, { onDelete: 'set null' }),
    dueAt: timestamp('due_at', { withTimezone: true }).notNull(),
    status: text('status', { enum: OWNER_ASK_STATUSES }).notNull().default('open'),
    /** What it waits on, where it waits: a person, an issue, a release. */
    waitsOn: text('waits_on'),
    issueId: uuid('issue_id').references(() => issues.id, { onDelete: 'set null' }),
    /** The last word on it, in its carrier's words. */
    note: text('note'),
    /** The last time its carrier said anything on it: an ask past due with none since is slipped. */
    lastUpdateAt: timestamp('last_update_at', { withTimezone: true }).notNull().defaultNow(),
    settledAt: timestamp('settled_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    openIdx: index('support_owner_asks_open_idx')
      .on(t.projectId, t.dueAt)
      .where(sql`status = 'open'`),
    dayIdx: index('support_owner_asks_project_created_idx').on(t.projectId, t.createdAt),
    statusChk: check(
      'support_owner_asks_status_chk',
      sql`${t.status} IN (${inList(OWNER_ASK_STATUSES)})`,
    ),
  }),
);
