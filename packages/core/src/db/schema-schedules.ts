import { SCHEDULE_KINDS } from '@forge/contracts/schedules';
import type { ScriptOpsDeclaration } from '@forge/contracts/script-sandbox';
import { relations, sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './schema-auth.js';
import { projects } from './schema-projects.js';

export const scheduleKinds = SCHEDULE_KINDS;

export type ScheduleKind = (typeof scheduleKinds)[number];

export const schedules = pgTable(
  'schedules',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    cron: text('cron').notNull(),
    // ISS-618 — nullable: a script-kind schedule has no prompt at all.
    // App-layer validation enforces prompt-required for kind='prompt'.
    prompt: text('prompt'),
    enabled: boolean('enabled').notNull().default(true),
    targetProjectSlug: text('target_project_slug'),
    nextRunAt: timestamp('next_run_at', { withTimezone: true }),
    params: jsonb('params'),
    kind: text('kind', { enum: scheduleKinds }).notNull().default('prompt'),
    script: text('script'),
    /** The read-only calls a script schedule declares on its project's forge-ops target (REQ-87 BC-1). */
    ops: jsonb('ops').$type<ScriptOpsDeclaration>(),
    /** The JSON object a script keeps between firings (ctx.state, REQ-87 BC-3); written by a firing that succeeded. */
    scriptState: jsonb('script_state').$type<Record<string, unknown>>(),
    /** The IANA zone the cron is read in; null reads it in UTC. */
    timeZone: text('time_zone'),
    /**
     * Who a cron firing acts as (ISS-30): whoever last saved the schedule. Null once that account
     * is gone, which refuses the run by name until an admin saves it again.
     */
    ownerId: uuid('owner_id').references(() => users.id, { onDelete: 'set null' }),
    /** How many cron slots one run now spans (ISS-2047): 1 as written, doubled each time its runs took no action three times running. */
    intervalFactor: integer('interval_factor').notNull().default(1),
    /** When core last stretched or ended this schedule on its own, and why; a person's save of the cron clears the factor, not the note. */
    adjustedAt: timestamp('adjusted_at', { withTimezone: true }),
    adjustedNote: text('adjusted_note'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    projectEnabledIdx: index('schedules_project_enabled_idx').on(t.projectId, t.enabled),
    nextRunAtIdx: index('schedules_next_run_at_idx').on(t.nextRunAt).where(sql`enabled = true`),
    scriptDoorsChk: check(
      'schedules_script_doors_chk',
      sql`(${t.ops} IS NULL OR (${t.kind} IN ('script', 'prompt') AND jsonb_typeof(${t.ops}) = 'object')) AND (${t.scriptState} IS NULL OR (${t.kind} IN ('script', 'prompt') AND jsonb_typeof(${t.scriptState}) = 'object' AND octet_length(${t.scriptState}::text) <= 16384))`,
    ),
    intervalFactorChk: check(
      'schedules_interval_factor_chk',
      sql`${t.intervalFactor} >= 1 AND ${t.intervalFactor} <= 8`,
    ),
  }),
);

export const schedulesRelations = relations(schedules, ({ one }) => ({
  project: one(projects, { fields: [schedules.projectId], references: [projects.id] }),
}));
