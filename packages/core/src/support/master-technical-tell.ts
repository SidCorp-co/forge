// A master's need of its owner reaches him through the room's agent, never in the master's words
// (ISS-1568, owner 2026-12-04: no logic exists in which a master answers in a room directly; the flow
// is master -> room agent -> room). `POST /:id/support/technical-needs` under a project's master
// credential (ISS-1405) is therefore a route into `master-tell.ts`: the need becomes the facts the
// agent of the project's technical thread is handed, and that agent puts it to the owner in one post
// of its own and carries his reply back. Core posts nothing and writes none of the owner's words.

import type { SupportMasterTechnicalRequest } from '@forge/contracts/support-technical';
import { tellRoomAgent } from './master-tell.js';
import { no } from './outcome.js';
import { sharedThreadOf, technicalChannelOf } from './technical-channel.js';

type Told = Awaited<ReturnType<typeof tellRoomAgent>>;

/** The facts a master's need hands the agent: what it needs, of whom it asks, and the message it answers. */
function factsOf(input: SupportMasterTechnicalRequest): string {
  const answers = input.answers
    ? ` It answers the owner's message ${input.answers} in that thread.`
    : '';
  return `The project's master has a need of the owner (${input.need}): ${input.text}${answers}`;
}

/**
 * Hand the agent of the project's technical thread a need the master holds. A project with no
 * thread, or naming a direct message beside its organization's shared room, is refused by name
 * (ISS-1623); a direct message where the organization shares none has no thread to hand facts to,
 * so it is refused by name too, naming `master-tells` and the thread it takes; nothing is posted.
 */
export async function tellTechnicalNeed(
  actor: { userId: string; projectId: string },
  input: SupportMasterTechnicalRequest,
): Promise<Told> {
  const channel = await technicalChannelOf(actor.projectId);
  if (!channel.ok) return channel;
  if (channel.value.kind !== 'thread') {
    return no(
      'SUPPORT_TECHNICAL_CHANNEL_NOT_A_THREAD',
      '/need',
      'this project\'s technical channel is a direct message, which has no thread to hand its agent facts in, and a master posts in no room itself. Hand the facts to the agent of a thread you can name with `POST /api/projects/:id/support/master-tells { thread, facts, rid? }`, or name the shared thread as the channel (the project document\'s `technicalChannel` { kind: "thread"}). Nothing was raised.',
    );
  }
  const to = await sharedThreadOf(actor.projectId, '/need');
  if (!to.ok) return to;
  if (to.value.kind !== 'thread') throw new Error('a shared thread resolved to a direct message');
  return tellRoomAgent(
    actor,
    { thread: to.value.thread, rid: to.value.room.rid, facts: factsOf(input) },
    { need: input.need },
  );
}
