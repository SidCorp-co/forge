import {
  ADOPTED_ACTS,
  ADOPTED_SESSION_LEVELS,
  ADOPTED_SESSION_STATES,
} from '@forge/contracts/adopted-sessions';
import { SESSION_STOP_KINDS } from '@forge/contracts/session-stops';
import { sql } from 'drizzle-orm';
import { check, index, jsonb, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { cases } from './schema-cases.js';
import { devices } from './schema-devices.js';

const listed = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

// A session a box watches and did not start (ISS-2384), one row per box and name.
export const adoptedSessions = pgTable(
  'adopted_sessions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    deviceId: uuid('device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    folder: text('folder').notNull(),
    role: text('role').notNull(),
    socket: text('socket').notNull(),
    target: text('target').notNull(),
    attachCommand: text('attach_command').notNull(),
    state: text('state', { enum: ADOPTED_SESSION_STATES }).notNull(),
    dialog: jsonb('dialog'),
    pane: jsonb('pane'),
    lastActivityAt: timestamp('last_activity_at', { withTimezone: true }),
    adoptedAt: timestamp('adopted_at', { withTimezone: true }).notNull().defaultNow(),
    reportedAt: timestamp('reported_at', { withTimezone: true }).notNull().defaultNow(),
    goneAt: timestamp('gone_at', { withTimezone: true }),
    releasedAt: timestamp('released_at', { withTimezone: true }),
    level: text('level', { enum: ADOPTED_SESSION_LEVELS }).notNull().default('watch'),
    holder: text('holder'),
  },
  (t) => ({
    deviceNameUq: unique('adopted_sessions_device_name_uq').on(t.deviceId, t.name),
    deviceListedIdx: index('adopted_sessions_device_listed_idx')
      .on(t.deviceId)
      .where(sql`released_at IS NULL`),
    stateChk: check(
      'adopted_sessions_state_chk',
      sql`${t.state} IN (${listed(ADOPTED_SESSION_STATES)})`,
    ),
    levelChk: check(
      'adopted_sessions_level_chk',
      sql`${t.level} IN (${listed(ADOPTED_SESSION_LEVELS)})`,
    ),
  }),
);

export const SESSION_STOP_RECORDS = ['stop', ...ADOPTED_ACTS] as const;

export const sessionStops = pgTable(
  'session_stops',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    deviceId: uuid('device_id')
      .notNull()
      .references(() => devices.id, { onDelete: 'cascade' }),
    sessionName: text('session_name').notNull(),
    record: text('record', { enum: SESSION_STOP_RECORDS }).notNull(),
    kind: text('kind', { enum: SESSION_STOP_KINDS }),
    text: text('text').notNull(),
    options: jsonb('options').$type<string[]>().notNull().default([]),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull(),
    clearedAt: timestamp('cleared_at', { withTimezone: true }),
    caseId: uuid('case_id').references(() => cases.id, { onDelete: 'set null' }),
    alertError: text('alert_error'),
  },
  (t) => ({
    episodeUq: unique('session_stops_episode_uq').on(
      t.deviceId,
      t.sessionName,
      t.record,
      t.firstSeenAt,
    ),
    recordChk: check(
      'session_stops_record_chk',
      sql`${t.record} IN (${listed(SESSION_STOP_RECORDS)})`,
    ),
    kindChk: check(
      'session_stops_kind_chk',
      sql`(${t.record} = 'stop') = (${t.kind} IS NOT NULL) AND (${t.kind} IS NULL OR ${t.kind} IN (${listed(SESSION_STOP_KINDS)}))`,
    ),
  }),
);
