// A master's words in a room it voices (ISS-1885, REQ-128): posted as the room's account, as written, and
// recorded as the master's. Core writes none of the words, checks nothing about the act and neither
// screens nor scrubs them (owner 17/12): the master is trusted, and one answer per message and a
// follow-up only on a new fact are its discipline, measured on the chat server. The post goes in the thread it names, or, naming none, opens a thread
// at the room's top level: how a master asks a person for an approval (FB-1130).

import type { SupportMasterPostRequest } from '@forge/contracts/support-channel';
import { derivedScope, markAskSent, reserveAsk, settleAsk } from '../conversations/index.js';
import { FIXED_REPLY_CONSTANT } from '../integrations/rocketchat/index.js';
import {
  checkPostImages,
  type PostedImage,
  postImagesAfter,
  stagePostImages,
} from './master-post-images.js';
import { matterKey } from './master-post-matter.js';
import {
  askNotInVoicedThreadRefusal,
  closesRefusal,
  forgetPromise,
  type PromiseWarning,
  promiseWaitIssueRefusal,
  promiseWaitWarning,
  recordPromise,
} from './master-promise.js';
import { masterVoiceOf } from './master-voice.js';
import { no, type Outcome } from './outcome.js';
import { refusalOf } from './refusals.js';
import { postReadFacts } from './room-incident-note.js';
import { readAgentPost } from './room-incident-watch.js';
import { insertAction, type RoomRow } from './store.js';
import { postInThread, postTopLevel, roomAuth, threadConversationOf } from './thread.js';

const TOOL = 'master_post';

/** Whether `room` is one its project's master voices: its binding carries `masterVoice`. */
export async function isVoiced(room: RoomRow): Promise<boolean> {
  return Boolean(await masterVoiceOf(room));
}

async function incidentsOf(
  room: RoomRow,
  messageId: string | null,
  thread: string,
  text: string,
): Promise<{ incidents?: string[] }> {
  const facts = postReadFacts(await readAgentPost(room, { messageId, thread, text }), room);
  return facts.length > 0 ? { incidents: facts } : {};
}

async function reservedBefore(
  actor: { userId: string; projectId: string },
  room: RoomRow,
  thread: string,
  ask: NonNullable<SupportMasterPostRequest['ask']>,
): Promise<Outcome<{ conversationId: string; askId: string }>> {
  const { namespace } = await roomAuth(room);
  const conversation = await threadConversationOf(room, namespace, thread);
  // the ask is the master's own project's where the room lists it: a shared room names no single one (FB-1418)
  const own = (await derivedScope(conversation.id)).includes(actor.projectId);
  const reserved = await reserveAsk(
    actor.userId,
    conversation.id,
    own && !ask.project ? { ...ask, project: actor.projectId } : ask,
  );
  if (!reserved.ok) {
    return {
      ok: false,
      refusals: reserved.refusals.map((r) =>
        refusalOf(
          'SUPPORT_REFUSED',
          r.path === '/subject' ? '/ask/subject' : r.path,
          `${r.code}: ${r.detail} Nothing was posted.`,
        ),
      ),
    };
  }
  return { ok: true, value: { conversationId: conversation.id, askId: reserved.value.id } };
}

async function stagedFiles(
  actor: { userId: string; projectId: string },
  room: RoomRow,
  attachments: SupportMasterPostRequest['attachments'],
) {
  const checked = await checkPostImages(actor.userId, actor.projectId, attachments);
  if (!checked.ok) return checked;
  return stagePostImages(room, checked.value);
}

export async function postInVoicedThread(
  actor: { userId: string; projectId: string },
  room: RoomRow,
  input: Pick<
    SupportMasterPostRequest,
    'text' | 'promise' | 'closes' | 'ask' | 'answers' | 'attachments' | 'matter' | 'tookAsk'
  > & {
    thread: string;
  },
): Promise<
  Outcome<{
    rid: string;
    messageId: string | null;
    thread: string;
    promise?: string;
    warnings?: PromiseWarning[];
    incidents?: string[];
    attachments?: PostedImage[];
  }>
> {
  const files = await stagedFiles(actor, room, input.attachments);
  if (!files.ok) return files;
  const unkept =
    (await promiseWaitIssueRefusal(actor.projectId, input.promise?.waitsOn, '/promise/waitsOn')) ??
    (await closesRefusal(room, input.thread, input.closes, actor.projectId));
  if (unkept) return unkept;
  const slot = input.ask ? await reservedBefore(actor, room, input.thread, input.ask) : null;
  if (slot && !slot.ok) return slot;
  // the owed item is stored before the words go out; a post that fails takes it back (ISS-1885)
  const promise = input.promise
    ? await recordPromise(
        room,
        input.thread,
        actor.userId,
        input.promise,
        new Date(),
        actor.projectId,
      )
    : undefined;
  let posted: Awaited<ReturnType<typeof postInThread>>;
  try {
    posted = await postInThread({ room, thread: input.thread, text: input.text, verbatim: true });
  } catch (err) {
    if (promise) await forgetPromise(promise);
    if (slot?.ok)
      await settleAsk(slot.value.conversationId, slot.value.askId, { state: 'withdrawn' });
    throw err;
  }
  if (slot?.ok) await markAskSent(slot.value.conversationId, slot.value.askId, {});
  const shown = await postImagesAfter(room, files.value, input.thread, posted.messageId);
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: posted.conversationId,
    thread: input.thread,
    kind: 'routed',
    actorKind: 'session',
    tool: TOOL,
    input: {
      text: input.text,
      by: actor.userId,
      voice: 'master',
      ...(input.closes ? { closes: input.closes } : {}),
      ...(input.answers ? { answers: input.answers } : {}),
      ...(input.matter ? { matter: matterKey(input.matter) } : {}),
      ...(promise ? { promise } : {}),
      ...(input.tookAsk ? { tookAsk: true } : {}),
      ...(slot?.ok ? { ask: slot.value.askId } : {}),
      ...(shown.posted.length > 0 ? { attachments: shown.posted } : {}),
      ...(room.projectId === actor.projectId ? {} : { for: actor.projectId }),
    },
    externalId: posted.messageId,
  });
  if (shown.failure) return shown.failure;
  const warning = promise
    ? await promiseWaitWarning(actor.projectId, promise, input.promise)
    : null;
  return {
    ok: true,
    value: {
      rid: room.rid,
      messageId: posted.messageId,
      thread: input.thread,
      ...(shown.posted.length > 0 ? { attachments: shown.posted } : {}),
      ...(promise ? { promise } : {}),
      ...(warning ? { warnings: [warning] } : {}),
      ...(slot?.ok ? { ask: slot.value.askId } : {}),
      ...(await incidentsOf(room, posted.messageId, input.thread, input.text)),
    },
  };
}

/**
 * A master's message that opens a thread in a room it voices (FB-1130): posted at the room's top level
 * as the room's account, as written, so a person it names can answer in the thread it becomes. The
 * message's own id is the thread; the record is kept under it, so the master reads the thread, and the
 * person's reply wakes the project's masters like any other message of the room.
 */
export async function openVoicedThread(
  actor: { userId: string; projectId: string },
  room: RoomRow,
  input: Pick<
    SupportMasterPostRequest,
    'text' | 'promise' | 'closes' | 'ask' | 'attachments' | 'matter' | 'tookAsk'
  >,
): Promise<
  Outcome<{
    rid: string;
    messageId: string | null;
    thread: string;
    incidents?: string[];
    attachments?: PostedImage[];
  }>
> {
  const noSlot = askNotInVoicedThreadRefusal(input);
  if (noSlot) return noSlot;
  // a thread that does not exist yet holds no promise to make or keep
  if (input.closes || input.promise) {
    return no(
      'SUPPORT_PROMISE_NOT_VOICED',
      input.promise ? '/promise' : '/closes',
      'a post opening a thread has no thread yet to hold a promise: open it, then make or keep the promise in a post naming its `thread`. Nothing was posted.',
    );
  }
  const files = await stagedFiles(actor, room, input.attachments);
  if (!files.ok) return files;
  const posted = await postTopLevel({
    room,
    text: input.text,
    proof: FIXED_REPLY_CONSTANT,
    verbatim: true,
  });
  if (!posted.messageId) {
    return no(
      'SUPPORT_REFUSED',
      '/text',
      `the chat server returned no message id for the post in ${room.rid}, so no thread was opened. Nothing is recorded.`,
    );
  }
  const shown = await postImagesAfter(room, files.value, posted.messageId, posted.messageId);
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: posted.conversationId,
    thread: posted.messageId,
    kind: 'routed',
    actorKind: 'session',
    tool: TOOL,
    input: {
      text: input.text,
      by: actor.userId,
      voice: 'master',
      opens: true,
      ...(input.matter ? { matter: matterKey(input.matter) } : {}),
      ...(input.tookAsk ? { tookAsk: true } : {}),
      ...(shown.posted.length > 0 ? { attachments: shown.posted } : {}),
      ...(room.projectId === actor.projectId ? {} : { for: actor.projectId }),
    },
    externalId: posted.messageId,
  });
  if (shown.failure) return shown.failure;
  return {
    ok: true,
    value: {
      rid: room.rid,
      messageId: posted.messageId,
      thread: posted.messageId,
      ...(shown.posted.length > 0 ? { attachments: shown.posted } : {}),
      ...(await incidentsOf(room, posted.messageId, posted.messageId, input.text)),
    },
  };
}
