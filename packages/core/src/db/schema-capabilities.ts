import { CAPABILITY_KINDS } from '@forge/contracts/capability-check';
import { sql } from 'drizzle-orm';
import {
  check,
  date,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { projects } from './schema-projects.js';

/**
 * Asks for a resource Forge already held, per project, day and kind (ISS-1693): one row is the count
 * of calls to the capability check that found what the agent was about to say was missing or ask a
 * person for. It holds no words of the ask and no value, only the count, so the fall of it can be read.
 */
export const capabilityHeldAsks = pgTable(
  'capability_held_asks',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    day: date('day', { mode: 'string' }).notNull(),
    kind: text('kind', { enum: CAPABILITY_KINDS }).notNull(),
    asks: integer('asks').notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.projectId, t.day, t.kind] }),
    kindChk: check(
      'capability_held_asks_kind_chk',
      sql`${t.kind} IN (${sql.raw(CAPABILITY_KINDS.map((k) => `'${k}'`).join(', '))})`,
    ),
    asksChk: check('capability_held_asks_asks_chk', sql`${t.asks} >= 1`),
  }),
);
