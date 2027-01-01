// ISS-2046 (REQ-138), owned by the `support` domain beside its rooms (`schema-support.ts`).

import {
  ROOM_INCIDENT_SIGNALS,
  ROOM_INCIDENT_STATES,
  type RoomIncidentLine,
} from '@forge/contracts/room-incidents';
import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './schema-auth.js';
import { projects } from './schema-projects.js';
import { supportRooms } from './schema-support.js';

const inList = (values: readonly string[]) => sql.raw(values.map((v) => `'${v}'`).join(', '));

export const supportRoomIncidents = pgTable(
  'support_room_incidents',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    roomId: uuid('room_id')
      .notNull()
      .references(() => supportRooms.id, { onDelete: 'cascade' }),
    bindingId: uuid('binding_id').notNull(),
    rid: text('rid').notNull(),
    thread: text('thread').notNull(),
    signal: text('signal', { enum: ROOM_INCIDENT_SIGNALS }).notNull(),
    subjectKey: text('subject_key').notNull(),
    quotes: jsonb('quotes').$type<RoomIncidentLine[]>().notNull(),
    agentPosts: jsonb('agent_posts').$type<RoomIncidentLine[]>().notNull().default([]),
    postsAnyway: jsonb('posts_anyway').$type<RoomIncidentLine[]>().notNull().default([]),
    state: text('state', { enum: ROOM_INCIDENT_STATES }).notNull().default('standing'),
    threadLink: text('thread_link'),
    ownersTold: jsonb('owners_told').$type<string[]>().notNull().default([]),
    postsTold: integer('posts_told').notNull().default(0),
    toldInChatAt: timestamp('told_in_chat_at', { withTimezone: true }),
    word: text('word'),
    wordBy: uuid('word_by').references(() => users.id, { onDelete: 'set null' }),
    wordMessageId: text('word_message_id'),
    resumedAt: timestamp('resumed_at', { withTimezone: true }),
    stoppedAt: timestamp('stopped_at', { withTimezone: true }),
    stoppedBy: uuid('stopped_by').references(() => users.id, { onDelete: 'set null' }),
    stopMessageId: text('stop_message_id'),
    stopWord: text('stop_word'),
    // ISS-2283 c137: the master's record that the incident is not about the agent, with its reason
    settledAt: timestamp('settled_at', { withTimezone: true }),
    settledBy: uuid('settled_by').references(() => users.id, { onDelete: 'set null' }),
    settleReason: text('settle_reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    oncePerSubject: uniqueIndex('support_room_incidents_subject_uq').on(
      t.rid,
      t.signal,
      t.subjectKey,
    ),
    standingIdx: index('support_room_incidents_standing_idx')
      .on(t.projectId, t.createdAt)
      .where(sql`state = 'standing'`),
    signalChk: check(
      'support_room_incidents_signal_chk',
      sql`${t.signal} IN (${inList(ROOM_INCIDENT_SIGNALS)})`,
    ),
    stateChk: check(
      'support_room_incidents_state_chk',
      sql`${t.state} IN (${inList(ROOM_INCIDENT_STATES)})`,
    ),
    settledChk: check(
      'support_room_incidents_settled_chk',
      sql`(${t.state} <> 'settled' OR ${t.settledAt} IS NOT NULL) AND (${t.settledAt} IS NULL) = (${t.settleReason} IS NULL)`,
    ),
  }),
);
