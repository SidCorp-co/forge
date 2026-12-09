// A room agent edits its own earlier post (ISS-1535, REQ-111; owner 2026-12-03: a correction of its
// own post edits that post and is never a new post). The post is the agent's own where its record
// (`service.ts:reply`, kind `reply`, the chat message as `externalId`) names this room and this
// thread: the edit door (`post-edit-door.ts`) reads that record and refuses any other message by
// name, so the agent can never rewrite a master's post, a report or a person's message. The new
// words are scrubbed and screened as the reply was, and go out through the outbound door's proof.
// The chat server (Rocket.Chat `chat.update`) may still refuse: its own edit settings are its
// own, and a refusal names why and leaves the post as it was. No window and no count is held here:
// when a post is better edited than followed by another is the agent's judgement, taught by the
// card (`edit-tool.ts:SUPPORT_EDIT_WINDOW_MINUTES`), and a correction posted as a new post, or an edit
// outside the window in a thread a master's facts came to, is measured (`reply-metrics.ts`), never refused.

import type { SupportEditRequest } from '@forge/contracts/support-edit';
import { replaceSentContent } from '../conversations/index.js';
import { askerOf, mentionRefusal } from './channel.js';
import {
  EDIT_NEW_ASK_FLAG,
  EDIT_TOOL,
  editAddsAsk,
  SUPPORT_EDIT_WINDOW_MINUTES,
} from './edit-tool.js';
import { knownThread, no, type Outcome, threadUnknown } from './outcome.js';
import { editBotPost, recordsOfMessage } from './post-edit-door.js';
import { screenForThread } from './screen.js';
import { doorOf } from './service.js';
import { insertAction, type RoomRow } from './store.js';
import { scrubbedForRoom } from './thread.js';

export type EditActInput = { action: 'edit' } & SupportEditRequest;

export { EDIT_TOOL, SUPPORT_EDIT_WINDOW_MINUTES };

const NOTHING = 'Nothing was changed in the room.';

export async function editReply(
  room: RoomRow,
  input: EditActInput,
): Promise<
  Outcome<{
    messageId: string;
    thread: string;
    text: string;
    editedAt: string;
    flag?: string;
  }>
> {
  const conversationId = await knownThread(room, input.thread);
  if (!conversationId) return threadUnknown(input.thread);
  const records = await recordsOfMessage(input.message);
  const posted = records.find((r) => r.kind === 'reply' && r.roomId === room.id);
  if (!posted || posted.thread !== input.thread) {
    return no(
      'SUPPORT_POST_UNKNOWN',
      '/message',
      `no reply of yours is message ${input.message} in thread ${input.thread}: name the \`messageId\` support.reply answered with. ${NOTHING}`,
    );
  }
  const text = await scrubbedForRoom(room, input.text);
  const asker = await askerOf(room, input.thread);
  const mentions = await mentionRefusal<never>(room, text, asker.username, input.thread);
  if (mentions) return mentions;
  const admitted = await screenForThread(
    room,
    conversationId,
    input.thread,
    text,
    await doorOf(room, asker.member),
    'reply',
  );
  if (!admitted.ok) return admitted;
  const out = await editBotPost({
    room,
    messageId: input.message,
    text: admitted.value.text,
    proof: admitted.value.proof,
    editor: { kind: 'own-reply', roomId: room.id, thread: input.thread },
  });
  if (!out.ok) {
    if ('refused' in out) return out.refused;
    return no(
      'SUPPORT_POST_UNCHANGED',
      '/message',
      `the chat server would not edit message ${input.message} in ${room.rid}: ${out.why}. ${NOTHING}`,
    );
  }
  // the thread's stored line reads as the room does, so a replay reads the corrected words
  await replaceSentContent({
    conversationId,
    externalId: input.message,
    content: admitted.value.text,
  });
  const before = (posted.input as { text?: unknown } | null)?.text;
  // taught, never refused (ISS-1709): the edit stands, the agent is told, and a person reads the flag
  const flag = editAddsAsk(typeof before === 'string' ? before : null, text)
    ? EDIT_NEW_ASK_FLAG
    : undefined;
  const row = await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId,
    thread: input.thread,
    kind: 'operation',
    actorKind: 'session',
    tool: EDIT_TOOL,
    input: {
      messageId: input.message,
      before: (posted.input as { text?: unknown } | null)?.text ?? null,
      text,
    },
    ...(flag ? { output: { flag: 'edit_added_ask' } } : {}),
    externalId: input.message,
  });
  return {
    ok: true,
    value: {
      messageId: input.message,
      thread: input.thread,
      text,
      editedAt: (row?.createdAt ?? new Date()).toISOString(),
      ...(flag ? { flag } : {}),
    },
  };
}
