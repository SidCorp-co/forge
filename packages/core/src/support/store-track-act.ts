// A room agent writes a store track (ISS-2341, FB-1700) through the store track door's judgement and write.

import type { SupportStoreTrackRequest } from '@forge/contracts/support-store-track';
import { judgeStoreTrack, writeStoreTrack } from '../store-tracks/index.js';
import type { OpsOutcome } from './ops-types.js';
import { knownThread, threadUnknown } from './outcome.js';
import type { Refusal } from './refusals.js';
import { insertAction, type RoomRow } from './store.js';

export type StoreTrackActInput = { action: 'store_track' } & SupportStoreTrackRequest;

export async function storeTrackAct(
  room: RoomRow,
  input: StoreTrackActInput,
): Promise<OpsOutcome<unknown>> {
  const { action: _, thread, ...body } = input;
  const conversationId = await knownThread(room, thread);
  if (!conversationId) return threadUnknown(thread);
  const judged = judgeStoreTrack(body);
  if (!judged.ok) return { ok: false, refusals: judged.refusals as Refusal[] };
  const answer = await writeStoreTrack(room.projectId, judged.value, {
    via: 'room',
    userId: room.principalUserId,
  });
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId,
    thread,
    kind: 'operation',
    actorKind: 'session',
    tool: 'store_track',
    input: judged.value,
    output: { replaced: answer.replaced?.version ?? null },
  });
  return { ok: true, value: answer };
}
