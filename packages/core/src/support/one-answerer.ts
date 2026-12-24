import { and, eq, sql } from 'drizzle-orm';
import type { Tx } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { lockXact } from '../lib/advisory-lock.js';
import type { VoicedReach } from './master-voice-reach.js';
import type { RoomRow } from './store.js';

export interface Answerer {
  by: 'master' | 'session';
  project: string;
  /** Every project the receiver placed the message on, where it named several: each is owed it (ISS-2207). */
  projects?: string[];
}

const HOLDER = sql<Answerer | null>`${supportActions.output}->'answerer'`;

export async function claimAnswer(
  tx: Tx,
  rid: string,
  message: string,
  mine: Answerer,
): Promise<{ holder: Answerer; won: boolean }> {
  await lockXact(tx, 'supportRoom', `answerer:${rid}:${message}`);
  const [held] = await tx
    .select({ holder: HOLDER })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportRooms.rid, rid),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.externalId, message),
        sql`${HOLDER} IS NOT NULL`,
      ),
    )
    .limit(1);
  return held?.holder ? { holder: held.holder, won: false } : { holder: mine, won: true };
}

export const answererOf = (room: RoomRow, voiced: VoicedReach | undefined): Answerer =>
  voiced
    ? { by: 'master', project: voiced.projects[0] ?? room.projectId }
    : { by: 'session', project: room.projectId };

export function answererIn(output: unknown): Answerer | null {
  return (output as { answerer?: Answerer } | null)?.answerer ?? null;
}
