import { ADOPTED_SESSION_STATES } from '@forge/contracts/adopted-sessions';
import { sql } from 'drizzle-orm';
import { check, index, jsonb, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { devices } from './schema-devices.js';

// A Claude Code session a box watches and did not start (ISS-2384): an operator's ops session in a
// tmux socket of its own. One row per box and name, written only by that box's report; a released
// row stays, reading `released`, and is no longer listed.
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
    /** `{ text, source, seenAt }` while stuck, else null. */
    dialog: jsonb('dialog'),
    /** The hooks' facts in the master pane's shape, as last reported. */
    pane: jsonb('pane'),
    lastActivityAt: timestamp('last_activity_at', { withTimezone: true }),
    adoptedAt: timestamp('adopted_at', { withTimezone: true }).notNull().defaultNow(),
    reportedAt: timestamp('reported_at', { withTimezone: true }).notNull().defaultNow(),
    goneAt: timestamp('gone_at', { withTimezone: true }),
    releasedAt: timestamp('released_at', { withTimezone: true }),
  },
  (t) => ({
    deviceNameUq: unique('adopted_sessions_device_name_uq').on(t.deviceId, t.name),
    deviceListedIdx: index('adopted_sessions_device_listed_idx')
      .on(t.deviceId)
      .where(sql`released_at IS NULL`),
    stateChk: check(
      'adopted_sessions_state_chk',
      sql`${t.state} IN (${sql.raw(ADOPTED_SESSION_STATES.map((s) => `'${s}'`).join(', '))})`,
    ),
  }),
);
