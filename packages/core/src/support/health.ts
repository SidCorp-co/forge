// Whether a bound room is answering, and if not, why (REQ-75 r5 BC-26). Each cause is one somebody
// can act on, named with what to do: the binding is off, or no longer names the group; the chat server refuses the bot or does not
// answer; the bot is not a member of the group; no core process listens for the bot's messages; no
// online box of the project can run the session, or it lacks what the room's grant needs; the
// session is not resident on its box; its recent turns all complete unanswered (ISS-1791). A room nobody can reach reads unhealthy, never silently fine.

import {
  SUPPORT_BOX_CAPABILITIES,
  type SupportHealthCause,
  type SupportRoomHealth,
} from '@forge/contracts/support';
import { and, count, desc, eq, gt, max, sql } from 'drizzle-orm';
import { boxLacks, sessionRowById, turnCredentialChatDevice } from '../agent-sessions/index.js';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { findBindingWithConnectionById } from '../integrations/index.js';
import {
  type BotMembership,
  connectionListening,
  fetchBotMembership,
} from '../integrations/rocketchat/index.js';
import { grantsOf, supportConfigOf } from './grants.js';
import { LOGIN_EXPIRED_DETAIL, lastTurnFailedLogin } from './login-failed.js';
import { mastersOfVoicedRoom, masterVoiceOf } from './master-voice.js';
import { roomMessagesOwed } from './master-voice-owed.js';
import { agentProjectSlugs } from './ops-scope.js';
import { titleWords } from './room-read-words.js';
import { bindingNamesRoom } from './rooms.js';
import type { RoomRow } from './store.js';
import { roomAuth } from './thread.js';

/** How long a room's chat-server read is reused: the room list refetches every 30 s. */
const MEMBERSHIP_TTL_MS = 30_000;
const memberships = new Map<string, { at: number; read: BotMembership }>();

/** Drop every cached chat-server read, so the next health read asks the server again. */
export function forgetMemberships(): void {
  memberships.clear();
}

async function membershipOf(room: RoomRow): Promise<BotMembership> {
  const cached = memberships.get(room.id);
  if (cached && Date.now() - cached.at < MEMBERSHIP_TTL_MS) return cached.read;
  const read = await roomAuth(room)
    .then(({ auth }) => fetchBotMembership(auth, room.rid))
    .catch(
      (err): BotMembership => ({
        state: 'unreachable',
        why: `the bot's connection could not be read (${err instanceof Error ? err.message : String(err)})`,
      }),
    );
  memberships.set(room.id, { at: Date.now(), read });
  return read;
}

/**
 * How many turns that completed unanswered, with no reply or stated silence from the session since,
 * read a room as not answering (ISS-1791): the same count as `turn-retry.ts:MAX_TRIES`, so one
 * odd turn is no cause and a third in a row is.
 */
export const UNANSWERED_TURNS_FOR_CAUSE = 3;

/** Only turns this recent count: past it the room's people have moved on (`HELD_MESSAGE_MAX_AGE_MS`). */
export const UNANSWERED_TURNS_WINDOW_MS = 2 * 60 * 60_000;

/**
 * The cause's text, or null where the room's recent turns are not all unanswered (ISS-1791). Pure
 * over what was read: `unanswered`, the turn_unanswered records within the window and after the
 * session's last reply or stated silence, and the time of the latest.
 */
export function unansweredTurnsCause(unanswered: number, latest: Date | null): string | null {
  if (unanswered < UNANSWERED_TURNS_FOR_CAUSE) return null;
  return `the session's last ${unanswered} turns completed with no reply, refusal or stated silence (support.silent) for the messages they took${latest ? `, the latest at ${latest.toISOString()}` : ''}, and it has said nothing since: it is resident and answers nobody; read its turns, and end the session so it restarts if it is stuck`;
}

/** The room's turn_unanswered records since the session last replied or stated a silence, within the window. */
async function unansweredTurnsOf(room: RoomRow, now: Date) {
  const [said] = await db
    .select({ at: max(supportActions.createdAt) })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, room.id),
        eq(supportActions.actorKind, 'session'),
        sql`${supportActions.kind} IN ('reply', 'silent')`,
      ),
    );
  const floor = new Date(now.getTime() - UNANSWERED_TURNS_WINDOW_MS);
  const since = said?.at && said.at > floor ? said.at : floor;
  const [row] = await db
    .select({ n: count(), latest: max(supportActions.createdAt) })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, room.id),
        eq(supportActions.tool, 'turn_unanswered'),
        gt(supportActions.createdAt, since),
      ),
    );
  return { n: row?.n ?? 0, latest: row?.latest ?? null };
}

async function unplacedByReceiverOf(room: RoomRow, now: Date) {
  const floor = new Date(now.getTime() - UNANSWERED_TURNS_WINDOW_MS);
  const [row] = await db
    .select({
      n: sql<number>`count(*) OVER ()`.mapWith(Number),
      at: supportActions.createdAt,
      cause: sql<string | null>`${supportActions.output}->'receiver'->>'cause'`,
    })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, room.id),
        eq(supportActions.kind, 'message_in'),
        sql`${supportActions.output}->'receiver'->>'state' = 'failed'`,
        gt(supportActions.createdAt, floor),
      ),
    )
    .orderBy(desc(supportActions.createdAt))
    .limit(1);
  return row ?? null;
}

/** Minutes a message may wait on its master, after the receiver placed it, before the room's health says so (ISS-2193). */
export const MASTER_WAIT_MINUTES = 10;

/**
 * The messages of chat room `rid` owed to a master for longer than `minutes`, unanswered: the visible wait
 * (REQ-143 BC-3). The owed list is the one the master reads, so a post that answers a message closes its wait here.
 */
export function masterWaitOf(
  owed: readonly { rid: string; sinceMs: number; core?: boolean }[],
  rid: string,
  minutes: number = MASTER_WAIT_MINUTES,
): { n: number; oldestMin: number } | null {
  const waiting = owed.filter((m) => m.rid === rid && !m.core && m.sinceMs >= minutes * 60_000);
  if (waiting.length === 0) return null;
  return {
    n: waiting.length,
    oldestMin: Math.floor(Math.max(...waiting.map((m) => m.sinceMs)) / 60_000),
  };
}

/** The capabilities the room's box must declare for its turns to run as its grant says. */
async function capabilitiesNeeded(room: RoomRow): Promise<string[]> {
  if (room.kind === 'operations') return ['confinedChatNetwork'];
  const grants = grantsOf(await supportConfigOf(room));
  const need = ['confinedChatNetwork', SUPPORT_BOX_CAPABILITIES.checkout];
  if (grants.abilities.includes('build')) need.push(SUPPORT_BOX_CAPABILITIES.build);
  if (grants.abilities.includes('run_commands')) need.push(SUPPORT_BOX_CAPABILITIES.commands);
  if (grants.abilities.includes('ops_reads')) need.push(SUPPORT_BOX_CAPABILITIES.reads);
  // a channel agent following sibling projects reads their checkouts on its box (ISS-874)
  if ((await agentProjectSlugs(room)).length > 0) need.push(SUPPORT_BOX_CAPABILITIES.siblings);
  return need;
}

/** The room's health and, where the bot can read it, the group's name. */
export async function roomHealth(
  room: RoomRow,
): Promise<{ health: SupportRoomHealth; name: string | null }> {
  const causes: { code: SupportHealthCause; detail: string }[] = [];
  const add = (code: SupportHealthCause, detail: string) => causes.push({ code, detail });

  const pair = await findBindingWithConnectionById(room.bindingId);
  if (!pair?.binding.active || !pair.connection.active) {
    add(
      'BINDING_OFF',
      "this room's Rocket.Chat binding or its bot connection is switched off, so nothing listens for it; switch it on in Project settings → Integrations → Rocket.Chat",
    );
  } else if (!bindingNamesRoom(pair.binding.config, room.rid)) {
    add(
      'ROOM_LEFT_BINDING',
      `binding ${room.bindingId} no longer names group ${room.rid}, so nothing answers this room; its record stays here. Bind the group again to have it answered`,
    );
  }

  const membership = await membershipOf(room);
  let name: string | null = null;
  if (membership.state === 'member') name = membership.name;
  else if (membership.state === 'not-member') {
    add(
      'BOT_NOT_IN_ROOM',
      `the bot is not a member of group ${room.rid}, so it receives none of its messages; add the bot to the group in Rocket.Chat`,
    );
  } else if (membership.state === 'rejected') {
    add(
      'BOT_REJECTED',
      `the chat server refused the bot's credential (${membership.status}); rotate the bot token on its Rocket.Chat connection`,
    );
  } else {
    add(
      'CHAT_UNREACHABLE',
      `${membership.why}; nothing in the group reaches Forge until it answers`,
    );
  }

  const listening = await connectionListening(room.connectionId);
  if (listening === 'nowhere' || listening === 'reconnecting') {
    add(
      'NOT_LISTENING',
      listening === 'nowhere'
        ? "no core process holds the bot's live connection, so the group's messages are not heard; core picks it up within a reload — if it stays so, read core's rocketchat log"
        : "this core holds the bot's connection and its socket is reconnecting; messages sent now are not heard until it is live",
    );
  }

  const unplaced = await unplacedByReceiverOf(room, new Date());
  if (unplaced) {
    add(
      'RECEIVER_UNPLACED',
      `${unplaced.n} message(s) of the last 2 h went to the room's agent unplaced after the receiver failed (the latest at ${unplaced.at.toISOString()}${unplaced.cause ? `: ${unplaced.cause}` : ''}); read the room's receiver turns on the Agents page`,
    );
  }

  // a room its project's master voices runs no session by design (ISS-1885): none is a fault there
  const voice = await masterVoiceOf(room);
  if (voice) {
    const owed = (
      await Promise.all((await mastersOfVoicedRoom(room, voice)).map((p) => roomMessagesOwed(p)))
    ).flat();
    const wait = masterWaitOf(owed, room.rid);
    if (wait)
      add(
        'MASTER_WAIT',
        `${wait.n} message(s) placed for a master have waited over ${MASTER_WAIT_MINUTES} min with no answer (the oldest ${wait.oldestMin} min); the master's owed list holds them`,
      );
    return { health: done(causes), name };
  }

  const session = room.sessionId ? await sessionRowById(room.sessionId) : null;
  if (!session) {
    add(
      'SESSION_NOT_LISTENING',
      'the room has no session yet; it is declared on the next message or warm-up',
    );
    return { health: done(causes), name };
  }
  const client = await turnCredentialChatDevice(session);
  if (!client.deviceId) {
    add(
      'NO_BOX',
      "no online runner box of this project can run the room's session; bring the project's runner online",
    );
    return { health: done(causes), name };
  }
  const box = await boxLacks(client.deviceId, await capabilitiesNeeded(room));
  if (box && box.lacks.length > 0) {
    add(
      'BOX_TOO_OLD',
      `the box ${titleWords(box.name, 'runner')} does not declare ${box.lacks.join(', ')}, which this room's grant needs; update its forge-runner`,
    );
  }
  const resident =
    session.status === 'running' ||
    (session.runtimeState === 'awaiting_input' && session.deviceId === client.deviceId);
  if (!resident) {
    add(
      'SESSION_NOT_LISTENING',
      `the session is not resident on its box (it is ${session.status}${session.failureReason ? `: ${session.failureReason}` : ''}); the warm-up sweep brings it back within a minute`,
    );
  }
  if (await lastTurnFailedLogin(session.id)) add('LOGIN_EXPIRED', LOGIN_EXPIRED_DETAIL);
  if (resident) {
    const turns = await unansweredTurnsOf(room, new Date());
    const why = unansweredTurnsCause(turns.n, turns.latest);
    if (why) add('TURNS_UNANSWERED', why);
  }
  return { health: done(causes), name };
}

const done = (causes: SupportRoomHealth['causes']): SupportRoomHealth => ({
  healthy: causes.length === 0,
  causes,
  checkedAt: new Date().toISOString(),
});
