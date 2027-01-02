// A message in a support group or an operations room (REQ-75 BC-11, BC-13, BC-18, BC-20): recorded as written on its
// thread's conversation and as a `message_in` action, marked received, and handed to the room's receiver (ISS-2111),
// which decides by meaning what the message is, whose it is and whether it needs a reaction; the room's session or
// master is handed it once the receiver is done. Core decides nothing about its content: the one thing it holds back
// is a writer past the per-minute cap, who is told so once in the thread (ISS-875). A person's answer to a proposal
// ("ok", "confirm …") is an ordinary message: the session cites it to `agree` (ISS-845).

import type { SupportRoomConfig } from '@forge/contracts/support';
import {
  type OperationsRoomConfig,
  operationsCovers,
  scopeOfOperationsRoom,
} from '@forge/contracts/support-operations';
import { pushProjectNow } from '../agent-sessions/index.js';
import { appendMessagesInOnce, lockConversationIn } from '../conversations/index.js';
import { db } from '../db/client.js';
import { meetRoomConfirmWaits } from '../feedback/index.js';
import {
  type ActiveConnection,
  type RocketChatIncomingMessage,
  type RoomShape,
  type Route,
  versionedKey,
} from '../integrations/rocketchat/index.js';
import { isTransientAbort } from '../lib/db-errors.js';
import { logger } from '../lib/logger.js';
import { isRefusal } from '../lib/refusal.js';
import { recordedFilesOf } from './files.js';
import { recordedImagesOf } from './images.js';
import { tellRoomNotice } from './last-resort.js';
import { masterVoiceOf } from './master-voice.js';
import { type VoicedReach, voicedBlockOf } from './master-voice-reach.js';
import { capReached } from './member-cap.js';
import { answererOf, claimAnswer } from './one-answerer.js';
import { receiveChannel, releaseAfterHold } from './receiver.js';
import { pendingMark } from './receiver-state.js';
import { noteRoomMessage } from './room-replies.js';
import { ensureSupportRoom } from './rooms.js';
import { clipMessage, limitsOf, threadOf } from './rules.js';
import { insertAction, type RoomRow } from './store.js';
import { senderAccount } from './temporary-account.js';
import { roomAuth, threadConversationOf } from './thread.js';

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

export async function handleSupportMessage(input: {
  connectionId: string;
  /** The live connection, or what a replay knows of it: whose messages are the bot's own. */
  ac: Pick<ActiveConnection, 'botUserId'>;
  route: Route;
  m: RocketChatIncomingMessage;
  shape: RoomShape;
  writtenAt?: Date;
  context?: true;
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
    room: operationsCovers(route.operations, input.m.rid)
      ? {
          kind: 'operations',
          scope: scopeOfOperationsRoom(route.operations as OperationsRoomConfig, input.m.rid),
        }
      : { kind: 'support', support: config },
  });
  const m = input.m;
  try {
    await takeIntoRoom(room, input, config);
  } catch (err) {
    await recordUnhandled(room, m, err);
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
    writtenAt?: Date;
    context?: true;
  },
  config: SupportRoomConfig,
): Promise<void> {
  const { m } = input;
  const { namespace } = await roomAuth(room);
  const thread = threadOf(m);
  const conversation = await threadConversationOf(room, namespace, thread);
  const author = { key: m.userId, label: m.username ?? null };
  // a sender with no Forge account holds a temporary one from their first message (ISS-1243 item 10)
  const account = await senderAccount(
    { source: 'rocketchat', namespace, externalId: author.key, label: author.label },
    room.kind === 'operations' ? undefined : room.projectId,
  );
  const addressed = addressedOf(m.mentions, input.ac.botUserId);

  const limits = limitsOf(config);
  const capped = await capReached(room, config, author, account);

  // a converted room is voiced by its project's master (ISS-1885): the message is recorded with the
  // projects whose masters it wakes once the receiver placed it (`receiver.ts`)
  // the choice is the chat room's, made once across every voiced record of it (`master-voice-reach.ts`);
  // a bot's post is a member's wait to no master
  const block = await voicedBlockOf(room, { thread, text: m.text, before: new Date() });
  const voiced =
    block && m.isBot ? { ...block, projects: [], notYours: true as const } : (block ?? undefined);
  const fresh = await recordInbound(room, conversation.id, thread, m, author, {
    deliver: !input.context,
    maxChars: limits.messageMaxChars,
    addressed,
    voiced: input.context ? undefined : voiced,
    ...(input.writtenAt ? { writtenAt: input.writtenAt } : {}),
    ...(capped ? { capped: limits.messagesPerUserPerMinute } : {}),
  });
  if (!fresh) return;
  releaseAfterHold(room.id);
  await receiveChannel(room.id);
}

/** Tries of one inbound write Postgres aborts as transient (40P01, 40001): the first and two more (FB-1922). */
const INBOUND_TRIES = 3;

/**
 * The message as the thread's conversation row and the room's `message_in` action, in one write.
 * False when this message was already taken (a redelivered frame). A message that is not for the
 * session (one past the limit) is recorded as already delivered. A write Postgres aborts as transient
 * is run again whole; any other throw, or the last try's, goes to the caller (ISS-2288 c181).
 */
async function recordInbound(...args: Parameters<typeof recordInboundOnce>): Promise<boolean> {
  for (let tried = 1; ; tried++) {
    try {
      return await recordInboundOnce(...args);
    } catch (err) {
      if (tried >= INBOUND_TRIES || !isTransientAbort(err)) throw err;
      logger.warn(
        { err, roomId: args[0].id, msgId: args[3].id, tried },
        'support: a member message write was aborted as transient; running it again',
      );
    }
  }
}

async function recordInboundOnce(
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
    capped?: number;
    writtenAt?: Date;
  },
): Promise<boolean> {
  const text = asked.maxChars ? clipMessage(m.text, asked.maxChars) : m.text;
  // an edit is its own record under the id and the version of the edit: taken once per version, and the
  // master reads it beside the message it corrects (`editOf`)
  const externalId = versionedKey(m);
  const fresh = await db.transaction(async (tx) => {
    // the thread's row first: the action's foreign key would take a shared lock on it that the append's
    // FOR UPDATE then waits behind, deadlocking two writers of one thread (FB-1922)
    await lockConversationIn(tx, conversationId);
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
          ...(opts.capped ? { capped: opts.capped } : {}),
          // the pictures it carries, which the session reads through support.image (ISS-1010)
          ...recordedImagesOf(m.images),
          // and every other upload, which attach_file carries to an item (ISS-1512)
          ...recordedFilesOf(m.files),
        },
        externalId,
        ...(asked.writtenAt ? { createdAt: asked.writtenAt } : {}),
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
    const written = await appendMessagesInOnce(tx, {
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
    if (written.length === 0) return true;
    // a message handed to the session, and not for others, that follows the bot's answer is read
    // for a correction (REQ-50 BC-1, room source); its text is the scrubbed text stored here
    if (opts.deliver && opts.addressed !== 'others') {
      await noteRoomMessage(tx, room, conversationId, written);
    }
    return true;
  });
  return fresh;
}
