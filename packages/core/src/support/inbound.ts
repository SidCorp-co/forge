// A message in a support group or an operations room (REQ-75 BC-11, BC-13, BC-18, BC-20): recorded on its thread's conversation
// and as a `message_in` action, marked received, and handed to the group's session — unless the
// writer is past the per-minute cap, who is told so once in the thread, or the room answers only mentions and the message is
// neither one nor a reply in a thread the session has replied in (ISS-985), which is kept as the thread's context. A person's
// answer to a proposal ("ok", "confirm …") is an ordinary message: the session cites it to `agree` (ISS-845).

import type { SupportRoomConfig } from '@forge/contracts/support';
import { pushProjectNow } from '../agent-sessions/index.js';
import { appendMessagesIn, rateLimitedLine } from '../conversations/index.js';
import { db } from '../db/client.js';
import { meetRoomConfirmWaits } from '../feedback/index.js';
import {
  type ActiveConnection,
  type RocketChatIncomingMessage,
  type RoomShape,
  type Route,
  reactToMessage,
  versionedKey,
} from '../integrations/rocketchat/index.js';
import { logger } from '../lib/logger.js';
import { isRefusal } from '../lib/refusal.js';
import { recordedFilesOf } from './files.js';
import { answersOfConfig } from './grants.js';
import { recordedImagesOf } from './images.js';
import { tellLastResort, tellRoomNotice } from './last-resort.js';
import { masterVoiceOf } from './master-voice.js';
import { type VoicedReach, voicedBlockOf } from './master-voice-reach.js';
import { capReached } from './member-cap.js';
import { answererOf, claimAnswer } from './one-answerer.js';
import { settleOwnerAnswer } from './owner-answer.js';
import { receiveThread } from './receiver.js';
import { pendingMark } from './receiver-state.js';
import { readMemberMessage, tellSoon } from './room-incident-watch.js';
import { noteRoomMessage } from './room-replies.js';
import { ensureSupportRoom } from './rooms.js';
import { clipMessage, limitsOf, threadOf } from './rules.js';
import { flagSecret } from './secret-flag.js';
import { type KeptHere, keepScreened, noneKept } from './secret-keep.js';
import { type Screened, screenMessage } from './secret-screen.js';
import { addressedInGroup, groupSharers, threadHeldByAnother } from './shared-group.js';
import { insertAction, type RoomRow, sessionRepliedInThread } from './store.js';
import { senderAccount } from './temporary-account.js';
import { roomAuth, threadConversationOf } from './thread.js';

const RECEIVED_EMOJI = 'eyes';

/** The `refused` action's tool naming a member message the room could not take (ISS-1046). */
export const UNHANDLED_TOOL = 'message_unhandled';

/**
 * Whom a message is for, as the chat server parsed its mentions (REQ-77 BC-6): the bot, someone else
 * (and not the bot), or nobody in particular. A fact for the session to read, never its text's claim.
 */
export type Addressed = 'you' | 'others' | 'nobody';

export function addressedOf(mentions: readonly string[], botUserId: string): Addressed {
  if (mentions.includes(botUserId)) return 'you';
  return mentions.length > 0 ? 'others' : 'nobody';
}

/**
 * Whether a room answering only mentions hands the session this message (REQ-75 r5, ISS-985): one
 * that mentions the bot, or one mentioning nobody that replies in a thread the session has already
 * replied in, where a person carrying on the conversation they opened with the bot expects it to
 * keep answering. A top-level message, a reply in a thread the bot never answered, and a reply
 * naming someone else stay the thread's context.
 */
async function heardInMentionsRoom(
  room: RoomRow,
  m: Pick<RocketChatIncomingMessage, 'tmid'>,
  addressed: Addressed,
): Promise<boolean> {
  if (addressed === 'you') return true;
  if (addressed !== 'nobody' || !m.tmid) return false;
  return sessionRepliedInThread(room.id, m.tmid);
}

/** A message as the technical channel's answer reads it: where, what, and the server's word on who. */
function ownerReplyOf(m: RocketChatIncomingMessage) {
  return {
    rid: m.rid,
    thread: m.tmid ?? null,
    // its pictures go with it, so the asking session is told of them and reads them (ISS-1362)
    message: {
      id: m.id,
      text: m.text,
      replyTo: m.replyToId ?? null,
      ...recordedImagesOf(m.images ?? []),
      ...recordedFilesOf(m.files),
    },
    author: { key: m.userId, label: m.username ?? null },
  };
}

export async function handleSupportMessage(input: {
  connectionId: string;
  /** The live connection, or what a replay knows of it: whose messages are the bot's own. */
  ac: Pick<ActiveConnection, 'botUserId'>;
  route: Route;
  m: RocketChatIncomingMessage;
  shape: RoomShape;
}): Promise<void> {
  const { route } = input;
  // an edit is taken only by a room its project's master voices, one record per version of the message
  // (ISS-1885); every other room has never taken one
  if (input.m.isEdited && !(await masterVoiceOf({ bindingId: route.bindingId }))) return;
  // an operations room runs under the default limits
  const config: SupportRoomConfig = route.support ?? {};
  if (input.shape !== 'group') {
    // a support binding names a group; a direct room bound so is refused, never answered as one
    logger.error(
      { connectionId: input.connectionId, rid: input.m.rid, projectId: route.projectId },
      'support: a support binding names a direct room; the message is refused, not answered',
    );
    return;
  }
  const room = await ensureSupportRoom({
    projectId: route.projectId,
    bindingId: route.bindingId,
    connectionId: input.connectionId,
    rid: input.m.rid,
    room: route.operations
      ? { kind: 'operations', scope: route.operations.scope }
      : { kind: 'support', support: config },
  });
  // a posted secret never reaches a record: the message is recorded and handed on without it (REQ-75
  // r6 BC-40), read by its label in English or Vietnamese, as account credentials written in chat
  // (ISS-1353), or as a key sent alone where its thread says so (ISS-1326; `secret-screen.ts`); what
  // was caught is kept in the bound project's vault first, and the text names it (ISS-1372)
  const screened = await screenMessage(room, input.m);
  const secret = screened.secret;
  const held = secret ? await keepHandedOver(room, input.m, screened) : null;
  const m = held ? { ...input.m, text: held.text } : input.m;
  try {
    await takeIntoRoom(room, { ...input, m }, config, held);
  } catch (err) {
    await recordUnhandled(room, m, err);
  }
}

/**
 * What the screen caught, kept in the vault before anything is recorded (`secret-keep.ts`). A keep
 * that fails leaves each value filtered and kept nowhere, logged by the failure's kind alone, so no
 * line can carry what it held; the session is told each was not kept because keeping it failed.
 */
async function keepHandedOver(
  room: RoomRow,
  m: RocketChatIncomingMessage,
  screened: Screened,
): Promise<KeptHere> {
  try {
    const { namespace } = await roomAuth(room);
    return await keepScreened(room, m, screened, namespace);
  } catch (err) {
    logger.error(
      { roomId: room.id, msgId: m.id, failure: err instanceof Error ? err.name : typeof err },
      'support: a credential handed over in a room was not kept; it stays filtered',
    );
    return noneKept(screened, 'failed');
  }
}

/**
 * A member's message the room could not take (ISS-1046): it was dropped with a server log alone, and
 * neither the person nor the master heard of it. It is recorded on the room as received but not
 * handled, with the refusal's code; the person is told in their thread, in core's last-resort line,
 * that it is kept; the project's master reads it on its nudge, once per room and cause. A failure to
 * record it is thrown, so the connection logs and reports it as before.
 */
async function recordUnhandled(
  room: RoomRow,
  m: RocketChatIncomingMessage,
  err: unknown,
): Promise<void> {
  const code = refusalCodeOf(err);
  const thread = threadOf(m);
  logger.error(
    { err, roomId: room.id, rid: room.rid, msgId: m.id, code },
    'support: a member message could not be taken; recorded as unhandled',
  );
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: null,
    thread,
    kind: 'refused',
    actorKind: 'core',
    tool: UNHANDLED_TOOL,
    input: { message: m.id, from: m.username ?? m.userId },
    output: { code, detail: err instanceof Error ? err.message : String(err) },
  });
  // the session never took it, so no agent can speak to it: the technical channel is told, once per
  // wait, and the room nothing (ISS-1531)
  await tellRoomNotice(
    room,
    'turn_failed',
    `a member's message could not be taken (${code})`,
  ).catch((told: unknown) =>
    logger.error({ err: told, roomId: room.id }, 'support: an unhandled message was not told'),
  );
}

/** The refusal code a throw carries, or what kind of throw it was where it carries none. */
function refusalCodeOf(err: unknown): string {
  if (isRefusal(err)) return err.refusals[0]?.code ?? err.fallbackCode;
  const cause = (err as { cause?: { code?: unknown } } | null)?.cause?.code;
  if (typeof cause === 'string') return cause;
  return err instanceof Error ? err.name : 'UNKNOWN';
}

/** A member's message in a room it was ensured for: recorded on its thread and handed on. */
async function takeIntoRoom(
  room: RoomRow,
  input: {
    connectionId: string;
    ac: Pick<ActiveConnection, 'botUserId'>;
    m: RocketChatIncomingMessage;
  },
  config: SupportRoomConfig,
  held: KeptHere | null,
): Promise<void> {
  const { m } = input;
  const { auth, namespace } = await roomAuth(room);
  const thread = threadOf(m);
  const conversation = await threadConversationOf(room, namespace, thread);
  const author = { key: m.userId, label: m.username ?? null };
  // a sender with no Forge account holds a temporary one from their first message (ISS-1243 item 10)
  const account = await senderAccount(
    { source: 'rocketchat', namespace, externalId: author.key, label: author.label },
    room.kind === 'operations' ? undefined : room.projectId,
  );
  const recordAndFlag = async (
    message: RocketChatIncomingMessage,
    by: { key: string; label: string | null },
    opts: {
      deliver: boolean;
      maxChars?: number;
      addressed?: Addressed;
      voiced?: VoicedReach | undefined;
      elsewhere?: true;
    },
  ): Promise<boolean> => {
    const fresh = await recordInbound(room, conversation.id, thread, message, by, opts);
    if (fresh && held) await flagSecret(room, conversation.id, thread, m.id, by, held);
    return fresh;
  };

  // the owner's reply in the project's technical channel, a thread of the shared operations room,
  // answers the ask waiting there: it reaches the asking session in the asker's thread, and is kept
  // here as context alone (ISS-1246). One that answers none of several waiting asks is still his
  // message to this room: each asker is told, and it goes on below as a turn (ISS-1391)
  if (room.kind === 'operations' && (await settleOwnerAnswer(ownerReplyOf(m))) === 'answered') {
    await recordAndFlag(m, author, { deliver: false, elsewhere: true });
    return;
  }

  // a room that answers only mentions keeps every other message as the thread's context (REQ-75 r5);
  // a channel agent's group may say so for itself (ISS-874)
  const mentionsOnly = answersOfConfig(m, config) === 'mentions';
  const { addressed, forAnother, namesThis } = addressedInGroup(
    m.text,
    addressedOf(m.mentions, input.ac.botUserId),
    await groupSharers(room),
    mentionsOnly,
  );
  // in a group shared with another project, a message naming that project is its, kept here as
  // context only (ISS-1220)
  if (forAnother) {
    await recordAndFlag(m, author, { deliver: false, elsewhere: true });
    return;
  }
  // a thread another binding of the group holds is its, kept here as context, unless this project is
  // named (ISS-1243)
  if (!namesThis && (await threadHeldByAnother(room, thread))) {
    await recordAndFlag(m, author, { deliver: false, elsewhere: true });
    return;
  }
  if (mentionsOnly && !(await heardInMentionsRoom(room, m, addressed))) {
    await recordAndFlag(m, author, { deliver: false, addressed });
    return;
  }

  const limits = limitsOf(config);
  if (await capReached(room, config, author, account)) {
    await recordAndFlag(m, author, { deliver: false });
    // the member is told once in this thread, in core's last-resort line naming them (ISS-875, ISS-1601)
    const who = author.label ?? author.key;
    const told = await tellLastResort(room, thread, 'rate_limited', who);
    if (told.posted) {
      await insertAction({
        roomId: room.id,
        projectId: room.projectId,
        conversationId: conversation.id,
        thread,
        kind: 'refused',
        actorKind: 'member',
        actorKey: author.key,
        actorLabel: author.label,
        tool: 'limit',
        output: {
          messagesPerUserPerMinute: limits.messagesPerUserPerMinute,
          posted: true,
          line: rateLimitedLine(who),
        },
        externalId: told.messageId,
      });
    }
    return;
  }

  // a converted room is voiced by its project's master (ISS-1885): the message is recorded with the
  // projects whose masters it wakes once the receiver placed it (`receiver.ts`)
  // the choice is the chat room's, made once across every voiced record of it (`master-voice-reach.ts`);
  // a bot's post is a member's wait to no master
  const block = await voicedBlockOf(room, { thread, text: m.text, before: new Date() });
  const voiced =
    block && m.isBot ? { ...block, projects: [], notYours: true as const } : (block ?? undefined);
  const fresh = await recordAndFlag(m, author, {
    deliver: true,
    maxChars: limits.messageMaxChars,
    addressed,
    voiced,
  });
  if (!fresh) return;
  if (!m.isEdited) void reactToMessage(auth, m.id, RECEIVED_EMOJI, true).catch(() => {});
  await receiveThread(room.id, conversation.id);
}

/**
 * The message as the thread's conversation row and the room's `message_in` action, in one write.
 * False when this message was already taken (a redelivered frame). A message that is not for the
 * session (one past the limit) is recorded as already delivered.
 */
async function recordInbound(
  room: RoomRow,
  conversationId: string,
  thread: string,
  m: RocketChatIncomingMessage,
  author: { key: string; label: string | null },
  asked: {
    deliver: boolean;
    maxChars?: number;
    addressed?: Addressed;
    voiced?: VoicedReach | undefined;
    elsewhere?: true;
  },
): Promise<boolean> {
  const text = asked.maxChars ? clipMessage(m.text, asked.maxChars) : m.text;
  // an edit is its own record under the id and the version of the edit: taken once per version, and the
  // master reads it beside the message it corrects (`editOf`)
  const externalId = versionedKey(m);
  let incident: Awaited<ReturnType<typeof readMemberMessage>> = null;
  const fresh = await db.transaction(async (tx) => {
    const answers = asked.deliver && (!asked.voiced || asked.voiced.projects.length > 0);
    const claim = answers
      ? await claimAnswer(tx, room.rid, externalId, answererOf(room, asked.voiced))
      : null;
    // another record of this chat room answers it: context here, as a message naming its project is
    const opts =
      claim && !claim.won
        ? {
            ...asked,
            deliver: false,
            elsewhere: true as const,
            voiced: asked.voiced && { ...asked.voiced, projects: [], notYours: true as const },
          }
        : asked;
    const action = await insertAction(
      {
        roomId: room.id,
        projectId: room.projectId,
        conversationId,
        thread,
        kind: 'message_in',
        actorKind: 'member',
        actorKey: author.key,
        actorLabel: author.label,
        // the server's own timestamp, which the room's latency is read from (BC-11)
        input: {
          text,
          ...(m.ts ? { ts: m.ts } : {}),
          // the chat server's own display name, read by the session as written (ISS-1741)
          ...(m.displayName ? { displayName: m.displayName } : {}),
          ...(opts.addressed ? { addressed: opts.addressed } : {}),
          // the message it quotes, which a master reads through the context door (BC-8)
          ...(m.replyToId && m.replyToId !== m.tmid ? { replyTo: m.replyToId } : {}),
          ...(m.isEdited ? { editOf: m.id } : {}),
          // posted by a bot or an app, as the server marks it: never a member's wait (ISS-1885)
          ...(m.isBot ? { bot: true } : {}),
          // kept as the thread's context, handed to no turn: no one's wait (ISS-1678)
          ...(opts.deliver ? {} : { context: true }),
          // the pictures it carries, which the session reads through support.image (ISS-1010)
          ...recordedImagesOf(m.images),
          // and every other upload, which attach_file carries to an item (ISS-1512)
          ...recordedFilesOf(m.files),
        },
        externalId,
        // a voiced room's message is no session's turn: the masters woken for it read their wait from this,
        // and whoever answers is handed the message only once the thread's receiver is done with it
        output: {
          ...(opts.voiced ? { voiced: opts.voiced } : {}),
          ...(claim ? { answerer: claim.holder } : {}),
          ...(claim?.won ? pendingMark() : {}),
        },
        deliveredAt: opts.deliver && !opts.voiced ? null : new Date(),
      },
      tx,
    );
    if (!action) return false;
    if (!opts.elsewhere && !opts.voiced?.notYours) {
      incident = await readMemberMessage(tx, room, {
        id: m.id,
        thread,
        text,
        at: m.ts ? new Date(m.ts) : new Date(),
        author,
        addressed: opts.addressed,
        bot: m.isBot === true,
      });
    }
    // a member's message is the event a confirm waiting on the next message in this thread of this
    // group waits for (ISS-902, ISS-1038); the item keeps which message it was
    // an edit is no new message: it confirms nothing waiting on the next one
    if (!m.isEdited)
      await meetRoomConfirmWaits(tx, {
        projectId: room.projectId,
        rid: room.rid,
        thread,
        id: m.id,
        author: author.label ?? author.key,
        text,
        at: new Date(),
      });
    // the bar on the project's pages reads the room's waiting message (REQ-15 BC-10)
    await pushProjectNow(tx, room.projectId, 'rooms');
    const written = await appendMessagesIn(tx, {
      conversationId,
      messages: [
        {
          role: 'user',
          content: m.text,
          authorUserId: null,
          authorLabel: author.label ?? author.key,
          authorKey: author.key,
          externalId,
          replyToExternalId: m.replyToId ?? null,
        },
      ],
    });
    // a message handed to the session, and not for others, that follows the bot's answer is read
    // for a correction (REQ-50 BC-1, room source); its text is the scrubbed text stored here
    if (opts.deliver && opts.addressed !== 'others') {
      await noteRoomMessage(tx, room, conversationId, written);
    }
    return true;
  });
  if (incident) tellSoon(incident);
  return fresh;
}
