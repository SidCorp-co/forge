// A master's words in a room it voices (ISS-1885, REQ-128): posted as the room's account, screened for the
// room's readers and recorded as the master's. Core writes none of the words and checks nothing about the
// act: the master is trusted, one answer per message and the follow-up on a new fact are its discipline,
// measured on the chat server. The post goes in the thread it names.

import type { SupportMasterPostRequest } from '@forge/contracts/support-channel';
import { masterVoiceOf } from './master-voice.js';
import type { Outcome } from './outcome.js';
import { screenForThread } from './screen.js';
import { insertAction, type RoomRow } from './store.js';
import { postInThread, scrubbedForRoom } from './thread.js';

const TOOL = 'master_post';

/** Whether `room` is one its project's master voices: its binding carries `masterVoice`. */
export async function isVoiced(room: RoomRow): Promise<boolean> {
  return Boolean(await masterVoiceOf(room));
}

export async function postInVoicedThread(
  actor: { userId: string; projectId: string },
  room: RoomRow,
  conversationId: string | null,
  input: Pick<SupportMasterPostRequest, 'text'> & { thread: string },
): Promise<Outcome<{ rid: string; messageId: string | null; thread: string }>> {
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
