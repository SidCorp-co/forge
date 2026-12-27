// The round trip a room is proven by (ISS-2327): the bot writes a marker line into a group holding
// no one else, its own stream hands it back to core, core finds the project's route for the room and
// acknowledges it with a reaction, and the line is removed. The line is recorded as core's operation,
// never as a message in, so no owed list, alarm or turn ever reads it.

import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import {
  type ActiveConnection,
  buildRoutes,
  connectionListening,
  deleteRoomMessage,
  postProbeLine,
  probeIdOf,
  type RocketChatIncomingMessage,
  type RocketChatRestAuth,
  reactToMessage,
} from '../integrations/rocketchat/index.js';
import { insertAction, type RoomRow } from './store.js';

export const ROOM_PROBE_TOOL = 'room_probe';
export const PROBE_ACK_EMOJI = ':white_check_mark:';
const WAIT_MS = 15_000;
const POLL_MS = 200;

interface Heard {
  routedTo: string | null;
  acknowledged: boolean;
}

export async function takeRoomProbe(input: {
  connectionId: string;
  ac: Pick<ActiveConnection, 'serverUrl' | 'authToken' | 'botUserId'>;
  m: RocketChatIncomingMessage;
}): Promise<void> {
  const { m, ac } = input;
  const probeId = probeIdOf(m.text);
  if (!probeId || m.isEdited) return;
  const [row] = await db
    .select({ id: supportActions.id, projectId: supportActions.projectId })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportActions.tool, ROOM_PROBE_TOOL),
        eq(supportActions.externalId, probeId),
        eq(supportRooms.rid, m.rid),
        sql`${supportActions.output} IS NULL`,
      ),
    )
    .limit(1);
  if (!row) return;
  const route = (await buildRoutes(input.connectionId)).get(m.rid);
  const own = route
    ? [route, ...route.shared].find((r) => r.projectId === row.projectId && r.voiced)
    : undefined;
  const auth = { serverUrl: ac.serverUrl, authToken: ac.authToken, userId: ac.botUserId };
  const heard: Heard = {
    routedTo: own?.projectSlug ?? null,
    acknowledged: own ? await reactToMessage(auth, m.id, PROBE_ACK_EMOJI, true) : false,
  };
  await db.update(supportActions).set({ output: heard }).where(eq(supportActions.id, row.id));
}

/** When the room's round trip last passed for its project, or null. */
export async function provenAtOf(room: RoomRow): Promise<string | null> {
  const [row] = await db
    .select({ at: supportActions.createdAt })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, room.id),
        eq(supportActions.tool, ROOM_PROBE_TOOL),
        sql`${supportActions.output}->>'acknowledged' = 'true'`,
      ),
    )
    .limit(1);
  return row ? row.at.toISOString() : null;
}

export type RoundTrip =
  | { ok: true; messageId: string }
  | {
      ok: false;
      code:
        | 'ROOM_SETUP_PROBE_NOT_SENT'
        | 'ROOM_SETUP_ROUND_TRIP_SILENT'
        | 'ROOM_SETUP_ROUTED_ELSEWHERE'
        | 'ROOM_SETUP_NOT_ACKNOWLEDGED'
        | 'ROOM_SETUP_PROBE_NOT_REMOVED';
      why: string;
    };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function listens(connectionId: string): Promise<boolean> {
  const until = Date.now() + WAIT_MS;
  for (;;) {
    const state = await connectionListening(connectionId);
    if (state === 'live' || state === 'elsewhere') return true;
    if (Date.now() > until) return false;
    await sleep(POLL_MS);
  }
}

async function heardOf(actionId: string): Promise<Heard | null> {
  const until = Date.now() + WAIT_MS;
  for (;;) {
    const [row] = await db
      .select({ output: supportActions.output })
      .from(supportActions)
      .where(eq(supportActions.id, actionId))
      .limit(1);
    if (row?.output) return row.output as Heard;
    if (Date.now() > until) return null;
    await sleep(POLL_MS);
  }
}

function judged(heard: Heard | null, slug: string): Exclude<RoundTrip, { ok: true }> | null {
  if (!heard) {
    return {
      ok: false,
      code: 'ROOM_SETUP_ROUND_TRIP_SILENT',
      why: `the test line was posted and core's stream returned nothing within ${WAIT_MS / 1000}s, so a message written in this room would not reach the project`,
    };
  }
  if (heard.routedTo !== slug) {
    return {
      ok: false,
      code: 'ROOM_SETUP_ROUTED_ELSEWHERE',
      why: `the test line was received and no binding of \`${slug}\` with a masterVoice block answers this room`,
    };
  }
  if (!heard.acknowledged) {
    return {
      ok: false,
      code: 'ROOM_SETUP_NOT_ACKNOWLEDGED',
      why: 'the test line was received and routed, and the chat server refused the bot reaction that acknowledges it',
    };
  }
  return null;
}

export async function roundTrip(args: {
  room: RoomRow;
  connectionId: string;
  auth: RocketChatRestAuth;
  slug: string;
}): Promise<RoundTrip> {
  const { room, auth, slug } = args;
  if (!(await listens(args.connectionId))) {
    return {
      ok: false,
      code: 'ROOM_SETUP_ROUND_TRIP_SILENT',
      why: 'no core process holds a live stream of this bot connection, so nothing written in the room would be heard',
    };
  }
  const probeId = randomUUID();
  const row = await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: null,
    thread: ROOM_PROBE_TOOL,
    kind: 'operation',
    actorKind: 'core',
    tool: ROOM_PROBE_TOOL,
    externalId: probeId,
  });
  if (!row) throw new Error(`support: the probe row of room ${room.id} was not written`);
  const posted = await postProbeLine(auth, room.rid, probeId);
  if (!posted.ok) return { ok: false, code: 'ROOM_SETUP_PROBE_NOT_SENT', why: posted.why };
  const failed = judged(await heardOf(row.id), slug);
  const removed = await deleteRoomMessage(auth, room.rid, posted.messageId);
  const left = removed.ok
    ? null
    : `the test line ${posted.messageId} is still there: ${removed.why}`;
  if (failed) return { ...failed, why: left ? `${failed.why}; ${left}` : failed.why };
  if (left) return { ok: false, code: 'ROOM_SETUP_PROBE_NOT_REMOVED', why: left };
  return { ok: true, messageId: posted.messageId };
}
