// A room agent's capability check (ISS-1693; owner via orchestrator 2026-12-08: the sid-growth room agent
// relayed "no browser" and "no live test account" to the owner as asks, while a Forge Box and two
// test-scope secrets stood held). Before it says a resource is missing, or asks a person for an account,
// browser, key or environment, the agent calls this with what it wants and is told what Forge holds for
// the room's project and the door that serves it. A check the agent calls, never a refusal: nothing here
// blocks a reply, and an ask that found what it asked for is counted per project and day.

import type { CapabilityCheckAnswer, SupportHoldsRequest } from '@forge/contracts/capability-check';
import { checkHoldings } from '../capabilities/index.js';
import { knownThread, type Outcome, threadUnknown } from './outcome.js';
import { insertAction, type RoomRow } from './store.js';

export type HoldsActInput = { action: 'holds' } & SupportHoldsRequest;

export async function holdsAct(
  room: RoomRow,
  input: HoldsActInput,
): Promise<Outcome<CapabilityCheckAnswer>> {
  const conversationId = await knownThread(room, input.thread);
  if (!conversationId) return threadUnknown(input.thread);
  const answer = await checkHoldings({
    projectId: room.projectId,
    want: input.want,
    audience: 'room',
  });
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId,
    thread: input.thread,
    kind: 'operation',
    actorKind: 'session',
    tool: 'holds',
    // the kinds read and what was held by name, never the words of the ask or a value
    input: { kinds: answer.kinds },
    output: { held: answer.held.map((h) => h.name), counted: answer.counted },
  });
  return { ok: true, value: answer };
}
