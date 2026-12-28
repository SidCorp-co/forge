// The store tracks a project holds (ISS-2341): one row per app, store and track, replaced on each write.
// It reads and writes `store_tracks` alone, so writing a store state creates, moves or renumbers no
// server release of the project.

import {
  PUBLIC_TRACK,
  STORE_TRACKS,
  type Store,
  type StoreTrack,
  type StoreTrackState,
  type StoreTrackWrite,
  type StoreTrackWriteAnswer,
} from '@forge/contracts/store-tracks';
import { and, asc, eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { storeTracks } from '../db/schema-store-tracks.js';

type Row = typeof storeTracks.$inferSelect;

export interface StoreTrackWriter {
  via: 'rest' | 'room';
  userId: string | null;
}

const trackOrder = (store: Store, track: string) =>
  (STORE_TRACKS[store] as readonly string[]).indexOf(track);

function stateOf(row: Row): StoreTrackState {
  return {
    app: row.app,
    store: row.store,
    track: row.track as StoreTrack,
    version: row.version,
    build: row.build,
    rollout: row.rollout,
    since: row.since.toISOString(),
    note: row.note,
    public: PUBLIC_TRACK[row.store] === row.track,
    writtenVia: row.writtenVia,
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Every store track of the project: by app, then store, then the track's place in its store. */
export async function listStoreTracks(projectId: string): Promise<StoreTrackState[]> {
  const rows = await db
    .select()
    .from(storeTracks)
    .where(eq(storeTracks.projectId, projectId))
    .orderBy(asc(sql`lower(${storeTracks.app})`), asc(storeTracks.store));
  return rows
    .map(stateOf)
    .sort(
      (a, b) =>
        a.app.toLowerCase().localeCompare(b.app.toLowerCase()) ||
        a.store.localeCompare(b.store) ||
        trackOrder(a.store, a.track) - trackOrder(b.store, b.track),
    );
}

/**
 * The state of one app on one store track, replacing what stood there. An app is matched by its name
 * without regard to case, and keeps the spelling it was first written with.
 */
export async function writeStoreTrack(
  projectId: string,
  write: StoreTrackWrite,
  writer: StoreTrackWriter,
): Promise<StoreTrackWriteAnswer> {
  return db.transaction(async (tx) => {
    const [held] = await tx
      .select()
      .from(storeTracks)
      .where(
        and(
          eq(storeTracks.projectId, projectId),
          sql`lower(${storeTracks.app}) = lower(${write.app})`,
          eq(storeTracks.store, write.store),
          eq(storeTracks.track, write.track),
        ),
      )
      .for('update');
    const values = {
      version: write.version,
      build: write.build ?? null,
      rollout: write.rollout ?? null,
      since: new Date(write.since),
      note: write.note ?? null,
      writtenVia: writer.via,
      writtenBy: writer.userId,
      updatedAt: new Date(),
    };
    const [row] = held
      ? await tx.update(storeTracks).set(values).where(eq(storeTracks.id, held.id)).returning()
      : await tx
          .insert(storeTracks)
          .values({ projectId, app: write.app, store: write.store, track: write.track, ...values })
          .returning();
    if (!row) throw new Error('store-tracks: the write returned no row');
    return { state: stateOf(row), replaced: held ? stateOf(held) : null, releases: 'untouched' };
  });
}
