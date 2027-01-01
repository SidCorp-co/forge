import {
  REGISTERED_AGENT_MANAGERS,
  REGISTERED_AGENT_PROGRAMS,
  REGISTERED_AGENT_STATES,
} from '@forge/contracts/registered-agents';
import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { cases } from './schema-cases.js';
import { devices } from './schema-devices.js';
import { projects } from './schema-projects.js';

const listed = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

// An agent session that is not Claude Code, registered on a box (ISS-2414): one row per project and
// name, written only by the box that registered it. It holds paths and a one-line summary, never
// transcript text.
export const registeredAgents = pgTable(
  'registered_agents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    deviceId: uuid('device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    manager: text('manager', { enum: REGISTERED_AGENT_MANAGERS }).notNull(),
    program: text('program', { enum: REGISTERED_AGENT_PROGRAMS }).notNull(),
    sessionIdFile: text('session_id_file').notNull(),
    sessionId: text('session_id'),
    transcript: text('transcript'),
    callerLog: text('caller_log'),
    state: text('state', { enum: REGISTERED_AGENT_STATES }).notNull(),
    reason: text('reason'),
    lastTurnAt: timestamp('last_turn_at', { withTimezone: true }),
    lastTurnBy: text('last_turn_by'),
    lastTurnSummary: text('last_turn_summary'),
    registeredAt: timestamp('registered_at', { withTimezone: true }).notNull().defaultNow(),
    reportedAt: timestamp('reported_at', { withTimezone: true }).notNull().defaultNow(),
    managerToldAt: timestamp('manager_told_at', { withTimezone: true }),
    managerCaseId: uuid('manager_case_id').references(() => cases.id, { onDelete: 'set null' }),
    managerTellError: text('manager_tell_error'),
  },
  (t) => ({
    projectNameUq: unique('registered_agents_project_name_uq').on(t.projectId, t.name),
    deviceIdx: index('registered_agents_device_idx').on(t.deviceId),
    stateChk: check(
      'registered_agents_state_chk',
      sql`${t.state} IN (${listed(REGISTERED_AGENT_STATES)})`,
    ),
    managerChk: check(
      'registered_agents_manager_chk',
      sql`${t.manager} IN (${listed(REGISTERED_AGENT_MANAGERS)})`,
    ),
    programChk: check(
      'registered_agents_program_chk',
      sql`${t.program} IN (${listed(REGISTERED_AGENT_PROGRAMS)})`,
    ),
  }),
);
