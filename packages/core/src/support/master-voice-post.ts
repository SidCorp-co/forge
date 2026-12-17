// A master's words in a thread of a room it voices (ISS-1885, REQ-128 revision 2): posted as the room's
// account, in the thread the owned message sits in, screened for the room's readers and recorded as the
// master's. Core writes none of the words. Three refusals, each naming what stands: the master's project
// is not the thread's owner (one owner per message), the thread holds no message core named an owner for
// (the old paths still serve a report thread), and every owned message here already has its answer, so a
// second post would be a second answer (BC-6): `followsUp` names a new fact, which is the one way past it.

import type { SupportMasterPostRequest } from '@forge/contracts/support-channel';
import { orgSiblingProjects } from '../projects/index.js';
import { masterVoiceOf } from './master-voice.js';
import { ownedInThread } from './master-voice-owed.js';
import { no, type Outcome } from './outcome.js';
import { screenForThread } from './screen.js';
import { insertAction, type RoomRow } from './store.js';
import { postInThread, scrubbedForRoom } from './thread.js';

const TOOL = 'master_post';

/**
 * Whether `room`'s thread is one its project's master voices: the room's binding carries `masterVoice`
 * and a message there has an owner. Null where the old paths apply (an unconverted room, a thread no
 * owned message is in).
 */
export async function voicedThread(room: RoomRow, thread: string) {
  if (!(await masterVoiceOf(room))) return null;
  const owned = await ownedInThread(room.id, thread);
  return owned.length > 0 ? owned : null;
}

export async function postInVoicedThread(
  actor: { userId: string; projectId: string },
  room: RoomRow,
  conversationId: string | null,
  input: Pick<SupportMasterPostRequest, 'text' | 'followsUp'> & { thread: string },
  owned: Awaited<ReturnType<typeof ownedInThread>>,
): Promise<Outcome<{ rid: string; messageId: string | null; thread: string }>> {
  const mine = owned.filter((m) => m.owner.projectId === actor.projectId);
  if (mine.length === 0) {
    const owner = owned.find((m) => !m.owner.chooser) ?? owned[0];
    const siblings = await orgSiblingProjects(actor.projectId);
    const self = siblings.find((p) => p.id === actor.projectId)?.slug ?? actor.projectId;
    return no(
      'MASTER_VOICE_NOT_OWNER',
      '/thread',
      `thread ${input.thread} of ${room.rid} is owned by the master of ${owner?.owner.project ?? 'another project'} (${owner?.owner.rule ?? 'recorded'}), not ${self}: one owner answers a message. Nothing was posted. Where the thread is yours, ask the owner's master or the room's people to hand it over.`,
    );
  }
  if (mine.every((m) => m.answered) && !input.followsUp) {
    return no(
      'MASTER_VOICE_ALREADY_ANSWERED',
      '/followsUp',
      `every message of yours in thread ${input.thread} of ${room.rid} already has its answer, so a second post would be a second answer to one message. Nothing was posted. Post again only for a new fact, naming the message you follow up on in \`followsUp\`.`,
    );
  }
  const text = await scrubbedForRoom(room, input.text);
  const admitted = await screenForThread(
    room,
    conversationId,
    input.thread,
    text,
    'support-reply',
    TOOL,
  );
  if (!admitted.ok) return admitted;
  const posted = await postInThread({
    room,
    thread: input.thread,
    text: admitted.value.text,
    proof: admitted.value.proof,
  });
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: posted.conversationId,
    thread: input.thread,
    kind: 'routed',
    actorKind: 'session',
    tool: TOOL,
    input: {
      text,
      by: actor.userId,
      voice: 'master',
      ...(room.projectId === actor.projectId ? {} : { for: actor.projectId }),
    },
    externalId: posted.messageId,
  });
  return { ok: true, value: { rid: room.rid, messageId: posted.messageId, thread: input.thread } };
}
