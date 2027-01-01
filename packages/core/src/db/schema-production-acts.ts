import { RESOURCE_TIERS, TIER_ACTS } from '@forge/contracts/tiers';
import { sql } from 'drizzle-orm';
import { check, index, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { users } from './schema-auth.js';
import { projects } from './schema-projects.js';

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

/**
 * An agent's act on a production resource (ISS-2418 c2): the record that stands where a person's
 * approval stood. Who (account, agency, seat, run), which credential (its token id), which act on
 * which resource through which door, and when. Never a value: `detail` holds names and counts only.
 */
export const productionActs = pgTable(
  'production_acts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
    actorId: uuid('actor_id').references(() => users.id, { onDelete: 'set null' }),
    agency: text('agency').notNull(),
    tokenId: uuid('token_id'),
    seat: text('seat'),
    runId: text('run_id'),
    act: text('act', { enum: TIER_ACTS }).notNull(),
    door: text('door').notNull(),
    resourceKind: text('resource_kind').notNull(),
    resourceName: text('resource_name'),
    tier: text('tier', { enum: RESOURCE_TIERS }).notNull(),
    detail: jsonb('detail')
      .$type<Record<string, string | number | boolean | null>>()
      .notNull()
      .default({}),
  },
  (t) => ({
    projectIdx: index('production_acts_project_idx').on(t.projectId, t.at),
    actChk: check('production_acts_act_chk', sql`${t.act} IN (${inList(TIER_ACTS)})`),
    tierChk: check('production_acts_tier_chk', sql`${t.tier} IN (${inList(RESOURCE_TIERS)})`),
    agencyChk: check('production_acts_agency_chk', sql`${t.agency} IN ('human', 'agent')`),
  }),
);
