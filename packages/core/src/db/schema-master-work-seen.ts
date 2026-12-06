import { index, jsonb, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { projects } from './schema-projects.js';

// the work lines a project's master was last composed a nudge over, by digest (ISS-1632): the box echoes
// the digest, and the delta is the lines now that these did not hold, so it survives a restart
export const masterWorkSeen = pgTable(
  'master_work_seen',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    digest: text('digest').notNull(),
    lines: jsonb('lines').$type<string[]>().notNull(),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.projectId, t.digest] }),
    projectSeenIdx: index('master_work_seen_project_seen_idx').on(t.projectId, t.firstSeenAt),
  }),
);
