// Who may act for a support group: only its own session, holding the token core handed its current
// turn. The room's agent account is a member of nothing, so every other route refuses it; these are
// the only ones that admit it, and they admit nothing else (REQ-75, the identity decision in
// `docs/proposals/rocketchat-support-session.md`). A channel agent's session answers every group of
// its binding under one account (REQ-77), so its act names the group it acts in: by the thread or
// the message it answers, or by `rid`.

import { and, eq, inArray, sql } from 'drizzle-orm';
import { boxSessionOfToken } from '../agent-sessions/index.js';
import { fencedProjectIds } from '../credentials/pat-scope.js';
import { fenceReaches } from '../credentials/token-fence.js';
import { db } from '../db/client.js';
import { supportActions } from '../db/schema-support.js';
import { masterVoiceOf } from './master-voice.js';
import { refuse } from './refusals.js';
import { type RoomRow, roomsOfPrincipal, roomsOfProject } from './store.js';
import { technicalThreadOf } from './technical-thread-room.js';

/** What an act names that says which of a channel agent's groups it is in. */
export interface RoomHint {
  rid?: string | undefined;
  thread?: string | undefined;
  message?: string | undefined;
  /** The act reads the same whichever group it is read from (its grant and project are shared). */
  anyRoom?: boolean;
}

const ANSWER_DOOR =
  "A project's master answers a parked question with POST /api/questions/<id>/answer (a person's question takes the person's recorded decision as `source: { decision }`)";
const TELLS_DOOR =
  "hands a room's agent the facts to say with POST /api/projects/:id/support/master-tells { thread, facts }";
const POSTS_DOOR =
  "posts in the room's thread itself with POST /api/projects/:id/support/master-posts { rid, thread, text }";
const FIXES_DOOR =
  'runs an act a project of a room it voices declares (a login created, say) with POST /api/projects/:id/support/master-fixes { rid, thread, tool, args, asker, message, project? }, and cites the answer that agrees with POST /api/projects/:id/support/master-fixes/agree';
const DRAFT_DOOR =
  'reads a draft against the room-reply shape with POST /api/projects/:id/support/master-draft-checks { draft, rid?, thread }, `thread` being the thread you post into, so the check can show, for a draft that asks, the answer already given there and the decision already recorded on an issue';
const READS_DOOR =
  "reads a thread of a room it reaches with GET /api/projects/:id/support/master-posts/threads/:thread?rid=<room> (the thread's recent posts) and GET /api/projects/:id/support/context?rid=<room>&thread=<thread> (its first message, what it quotes and its files), each taking the room and the thread";
const RELEASE_DOOR =
  "records a declared decider's go or hold on a release, said in a room it voices, with POST /api/projects/:id/support/master-release-decisions { rid, thread, message, project, version, decision }";
const RULING_DOOR =
  "records a project admin's ruling for a production act (or, for any other environment, the owner's ruling), said in a room it voices, with POST /api/projects/:id/support/master-rulings { rid, thread, message, project, act: issue.rule_production | issue.rule, item, ruling: { act, environment } }, and the owner's word declaring a testing profile on any environment, production included, with act testing_profile.declare, item the profile, testing { environment, actors }";
const SETTLES_DOOR =
  'settles with no post a message or a fact a post in its thread already covers with POST /api/projects/:id/support/master-settles { rid, thread, messages, answer, reason }';
const NEEDS_DOOR = 'puts a need to the owner with POST /api/projects/:id/support/technical-needs';

const SECRET_DOOR =
  'asks for a credential in a room it voices, with no person carrying it, with POST /api/projects/:id/support/master-secret-links { rid, thread, why, kind, the slot, presign? }';

export type RoomVoicing = 'converted' | 'relayed' | 'either';

/** What a project's master, which holds no room session, uses in place of a room act: the door its room accepts (ISS-1977, ISS-2049). */
export const masterDoors = (voicing: RoomVoicing): string => {
  const room =
    voicing === 'converted'
      ? `, in a room its binding converted, ${POSTS_DOOR}`
      : voicing === 'relayed'
        ? `, ${TELLS_DOOR}`
        : `, ${TELLS_DOOR} in a room still relayed, and in a room its binding converted ${POSTS_DOOR}`;
  const fixes =
    voicing === 'relayed'
      ? ''
      : ` ${FIXES_DOOR}, ${SECRET_DOOR}, ${RELEASE_DOOR}, ${RULING_DOOR}, ${SETTLES_DOOR},`;
  return `${ANSWER_DOOR}${room},${fixes} ${READS_DOOR}, ${DRAFT_DOOR}, and ${NEEDS_DOOR}.`;
};

export const MASTER_DOORS = masterDoors('either');

async function voicingOf(projectId: string, rid: string | undefined): Promise<RoomVoicing> {
  const rooms = await roomsOfProject(projectId);
  const named = rid === undefined ? [] : rooms.filter((r) => r.rid === rid);
  const pool = named.length > 0 ? named : rooms;
  const voiced = await Promise.all(pool.map(async (r) => Boolean(await masterVoiceOf(r))));
  if (voiced.length === 0 || voiced.some((v) => v) === voiced.some((v) => !v)) return 'either';
  return voiced[0] ? 'converted' : 'relayed';
}

export async function sessionCaller(
  caller: {
    userId: string;
    tokenId: string | null | undefined;
    projectId: string;
  },
  hint: RoomHint = {},
): Promise<RoomRow> {
  const rooms = await roomsOfPrincipal(caller.userId);
  // the session a turn token was minted for, chat door or not: an owner-mode channel agent is none
  const tokenSession = caller.tokenId ? await boxSessionOfToken(caller.tokenId) : null;
  const session = rooms[0]?.sessionId ?? null;
  const sameSession = tokenSession !== null && tokenSession === session;
  // the turn's token is fenced to its project: a route naming another project is refused by the fence too
  const fenced = fenceReaches(fencedProjectIds(), caller.projectId);
  if (rooms.length === 0 || rooms[0]?.projectId !== caller.projectId || !sameSession || !fenced) {
    throw refuse(
      'SUPPORT_NOT_THE_ROOM_SESSION',
      `only a support group's own session, under the token its current turn was handed, acts here. ${masterDoors(await voicingOf(caller.projectId, hint.rid))}`,
    );
  }
  return roomOf(rooms, hint);
}

/** The one group of the principal's rooms an act is in. */
async function roomOf(rooms: readonly RoomRow[], hint: RoomHint): Promise<RoomRow> {
  const [only] = rooms;
  if (rooms.length === 1 && only) return only;
  const rids = rooms.map((r) => r.rid).join(', ');
  if (hint.rid !== undefined) {
    const named = rooms.find((r) => r.rid === hint.rid) ?? (await roomOfTechnicalRid(rooms, hint));
    if (named) return named;
    throw refuse(
      'SUPPORT_ROOM_AMBIGUOUS',
      `this session answers the groups ${rids}, and not ${hint.rid}: name one of them as \`rid\``,
      '/rid',
    );
  }
  const found = (await roomOfRecord(rooms, hint)) ?? (await roomOfTechnicalThread(rooms, hint));
  if (found) return found;
  if (hint.anyRoom && only) return only;
  throw refuse(
    'SUPPORT_ROOM_AMBIGUOUS',
    hint.thread || hint.message
      ? `no group this session answers (${rids}) holds ${hint.thread ? `the thread ${hint.thread}` : `the message ${hint.message}`}: name the thread you were handed, or the group as \`rid\``
      : `this session answers several groups (${rids}): name the one this act is for as \`rid\``,
    hint.thread ? '/thread' : hint.message ? '/message' : '/rid',
  );
}

/** The room whose record holds the thread or the message the act names. */
async function roomOfRecord(rooms: readonly RoomRow[], hint: RoomHint): Promise<RoomRow | null> {
  if (!hint.thread && !hint.message) return null;
  const ids = rooms.map((r) => r.id);
  const [row] = await db
    .select({ roomId: supportActions.roomId })
    .from(supportActions)
    .where(
      and(
        inArray(supportActions.roomId, ids),
        hint.thread
          ? eq(supportActions.thread, hint.thread)
          : eq(supportActions.externalId, hint.message ?? ''),
      ),
    )
    .limit(1);
  return rooms.find((r) => r.id === row?.roomId) ?? null;
}

/**
 * The group whose project's own thread of the shared operations room holds the thread or message the
 * act names (ISS-1359): the owner is asked there since ISS-1271 and answers there, recorded on the
 * shared room's row, so no group of the session holds it. The read then goes to that thread alone.
 */
async function roomOfTechnicalThread(
  rooms: readonly RoomRow[],
  hint: RoomHint,
): Promise<RoomRow | null> {
  if (!hint.thread && !hint.message) return null;
  for (const room of rooms) {
    const technical = await technicalThreadOf(room);
    if (!technical) continue;
    if (hint.thread) {
      if (hint.thread === technical.thread) return room;
      continue;
    }
    const [row] = await db
      .select({ thread: supportActions.thread })
      .from(supportActions)
      .where(
        and(
          eq(supportActions.roomId, technical.shared.id),
          eq(supportActions.externalId, hint.message ?? ''),
        ),
      )
      .limit(1);
    if (row?.thread === technical.thread) return room;
  }
  return null;
}

/**
 * The group whose project's technical channel is the room `rid` names (ISS-1347, FB-794): the shared
 * operations room it raises in, or a direct message it raised in. The owner answers there, so an act
 * citing his message there may name that room; the thread or message it names picks the group.
 */
async function roomOfTechnicalRid(
  rooms: readonly RoomRow[],
  hint: RoomHint,
): Promise<RoomRow | null> {
  const raisedIn = await db
    .select({ roomId: supportActions.roomId })
    .from(supportActions)
    .where(
      and(
        inArray(
          supportActions.roomId,
          rooms.map((r) => r.id),
        ),
        sql`${supportActions.output} ->> 'rid' = ${hint.rid ?? ''}`,
      ),
    );
  const raised = new Set(raisedIn.map((r) => r.roomId));
  const ofChannel: RoomRow[] = [];
  for (const room of rooms) {
    if (raised.has(room.id) || (await technicalThreadOf(room))?.shared.rid === hint.rid) {
      ofChannel.push(room);
    }
  }
  if (ofChannel.length <= 1) return ofChannel[0] ?? null;
  return (
    (await roomOfRecord(ofChannel, hint)) ??
    (await roomOfTechnicalThread(ofChannel, hint)) ??
    (hint.anyRoom ? (ofChannel[0] ?? null) : null)
  );
}
