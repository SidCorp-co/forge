// ISS-2341 (REQ-159), owned by the `store-tracks` domain: what each mobile app of a project is on in
// each store track, one row per app, store and track. No column points at a release: a store track is
// kept apart from the project's server release sequence.

import { STORE_TRACKS, STORES } from '@forge/contracts/store-tracks';
import { sql } from 'drizzle-orm';
import {
  check,
  index,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { users } from './schema-auth.js';
import { projects } from './schema-projects.js';

const pairs = Object.entries(STORE_TRACKS)
  .flatMap(([store, tracks]) => tracks.map((t) => `('${store}', '${t}')`))
  .join(', ');

export const storeTracks = pgTable(
  'store_tracks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => projects.id, { onDelete: 'cascade' }),
    app: text('app').notNull(),
    store: text('store', { enum: STORES }).notNull(),
    track: text('track').notNull(),
    version: text('version').notNull(),
    build: text('build'),
    rollout: real('rollout'),
    since: timestamp('since', { withTimezone: true }).notNull(),
    note: text('note'),
    writtenVia: text('written_via', { enum: ['rest', 'room'] }).notNull(),
    writtenBy: uuid('written_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    onePerTrack: uniqueIndex('store_tracks_app_track_uq').on(
      t.projectId,
      sql`lower(${t.app})`,
      t.store,
      t.track,
    ),
    projectIdx: index('store_tracks_project_id_idx').on(t.projectId),
    trackChk: check('store_tracks_track_chk', sql`(${t.store}, ${t.track}) IN (${sql.raw(pairs)})`),
    writtenViaChk: check('store_tracks_written_via_chk', sql`${t.writtenVia} IN ('rest', 'room')`),
    rolloutChk: check(
      'store_tracks_rollout_chk',
      sql`${t.rollout} IS NULL OR (${t.rollout} >= 0 AND ${t.rollout} <= 100)`,
    ),
  }),
);
