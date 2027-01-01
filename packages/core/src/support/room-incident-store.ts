// The rows a room incident is read from and written to (REQ-138).

import type {
  RoomIncidentLine,
  RoomIncidentSignal,
  RoomIncidentView,
} from '@forge/contracts/room-incidents';
import { ROOM_INCIDENT_CAREFUL } from '@forge/contracts/room-incidents';
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  sql,
} from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { organizationMembers, projects } from '../db/schema.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { supportRoomIncidents } from '../db/schema-support-room-incidents.js';
import { supportChannelSwitches } from '../db/schema-support-switches.js';
import { writerRoles } from './channel-read.js';
import { isBotShaped, isMachineNotice } from './master-voice-person.js';
import { ownerBellOf } from './owner-notice.js';
import { REPEAT_WINDOW_MS, type RoomLine } from './room-incident-read.js';
import type { ActionRow, RoomRow } from './store.js';
import { MASTER_POST } from './thread-answer.js';

export type IncidentRow = typeof supportRoomIncidents.$inferSelect;
type Exec = Tx | typeof db;

const LINES_MAX = 5_000;
const POSTS_BESIDE = 3;

const agentPost = or(
  and(eq(supportActions.kind, 'reply'), eq(supportActions.actorKind, 'session')),
  and(
    eq(supportActions.kind, 'routed'),
    eq(supportActions.tool, MASTER_POST),
    sql`${supportActions.input}->>'report' IS NULL AND ${supportActions.input}->>'replaced' IS NULL`,
  ),
);
const memberLine = and(
  eq(supportActions.kind, 'message_in'),
  eq(supportActions.actorKind, 'member'),
  sql`${supportActions.input}->>'editOf' IS NULL`,
);

type Said = {
  text?: string;
  ts?: string;
  addressed?: RoomLine['addressed'];
  replyTo?: string;
  bot?: boolean;
};

function lineOf(r: ActionRow): RoomLine | null {
  const input = (r.input ?? {}) as Said;
  if (typeof input.text !== 'string' || input.text.trim() === '') return null;
  const base = { messageId: r.externalId, thread: r.thread, text: input.text };
  if (r.kind !== 'message_in') {
    return { ...base, who: 'agent', author: null, authorKey: null, at: r.createdAt.toISOString() };
  }
  const voiced = (r.output as { voiced?: { notYours?: true } } | null)?.voiced;
  if (input.bot || isMachineNotice(input.text) || isBotShaped(input.text) || voiced?.notYours) {
    return null;
  }
  const said = input.ts ? new Date(input.ts) : r.createdAt;
  return {
    ...base,
    who: 'member',
    author: r.actorLabel ?? r.actorKey,
    authorKey: r.actorKey,
    at: (Number.isNaN(said.getTime()) ? r.createdAt : said).toISOString(),
    addressed: input.addressed,
    replyTo: input.replyTo ?? null,
  };
}

export const quoteOf = (l: RoomLine): RoomIncidentLine => ({
  messageId: l.messageId,
  thread: l.thread,
  author: l.author,
  text: l.text,
  at: l.at,
});

const UNANSWERED_SHOWN = 3;
const UNANSWERED_WITHIN_MS = 24 * 3_600_000;

/** The agent's own posts of the last day, other than `post`, after which no person wrote in their thread: no meaning is read. */
export function unansweredPostsOf(post: RoomLine, lines: readonly RoomLine[]): RoomIncidentLine[] {
  const at = (l: RoomLine) => new Date(l.at).getTime();
  return lines
    .filter(
      (l) =>
        l.who === 'agent' &&
        l.messageId !== null &&
        l.messageId !== post.messageId &&
        at(post) - at(l) <= UNANSWERED_WITHIN_MS &&
        !lines.some((m) => m.who === 'member' && m.thread === l.thread && at(m) > at(l)),
    )
    .slice(-UNANSWERED_SHOWN)
    .map(quoteOf);
}

export async function linesOf(roomIds: string[], from: Date, to: Date): Promise<RoomLine[]> {
  if (roomIds.length === 0) return [];
  const rows = await db
    .select()
    .from(supportActions)
    .where(
      and(
        inArray(supportActions.roomId, roomIds),
        gte(supportActions.createdAt, from),
        lt(supportActions.createdAt, to),
        or(agentPost, memberLine),
      ),
    )
    .orderBy(asc(supportActions.createdAt), asc(supportActions.id))
    .limit(LINES_MAX);
  const seen = new Set<string>();
  return rows.flatMap((r) => {
    const line = lineOf(r);
    if (!line || (line.messageId && seen.has(line.messageId))) return [];
    if (line.messageId) seen.add(line.messageId);
    return [line];
  });
}

export const recentLines = (roomId: string, now: Date) =>
  linesOf([roomId], new Date(now.getTime() - REPEAT_WINDOW_MS), new Date(now.getTime() + 1_000));

export async function postsBefore(roomId: string, exec: Exec = db): Promise<RoomIncidentLine[]> {
  const rows = await exec
    .select()
    .from(supportActions)
    .where(and(eq(supportActions.roomId, roomId), agentPost))
    .orderBy(desc(supportActions.createdAt))
    .limit(POSTS_BESIDE);
  return rows.reverse().flatMap((r) => {
    const line = lineOf(r);
    return line ? [quoteOf(line)] : [];
  });
}

export async function botWriters(
  room: Pick<RoomRow, 'projectId' | 'rid'>,
): Promise<(key: string | null, label: string | null) => boolean> {
  const outside = await db
    .select({ key: supportChannelSwitches.outsideBotUserId })
    .from(supportChannelSwitches)
    .where(eq(supportChannelSwitches.rid, room.rid));
  const marked = await db
    .selectDistinct({ key: supportActions.actorKey })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportRooms.rid, room.rid),
        eq(supportActions.kind, 'message_in'),
        sql`${supportActions.input}->>'bot' = 'true'`,
      ),
    );
  const keys = new Set([...outside, ...marked].flatMap((b) => (b.key ? [b.key] : [])));
  const roles = await writerRoles(room.projectId, room.rid);
  return (key, label) =>
    (key !== null && keys.has(key)) ||
    (label !== null && (roles.get(label.toLowerCase())?.includes('bot') ?? false));
}

export async function keepIncident(
  room: RoomRow,
  found: {
    signal: RoomIncidentSignal;
    subjectKey: string;
    thread: string;
    quotes: RoomIncidentLine[];
    agentPosts: RoomIncidentLine[];
  },
  exec: Exec = db,
): Promise<IncidentRow> {
  const last = JSON.stringify(found.quotes.slice(-1));
  const [row] = await exec
    .insert(supportRoomIncidents)
    .values({
      projectId: room.projectId,
      roomId: room.id,
      bindingId: room.bindingId,
      rid: room.rid,
      ...found,
    })
    .onConflictDoUpdate({
      target: [
        supportRoomIncidents.rid,
        supportRoomIncidents.signal,
        supportRoomIncidents.subjectKey,
      ],
      set: {
        quotes: sql`CASE WHEN support_room_incidents.quotes @> ${last}::jsonb THEN support_room_incidents.quotes ELSE support_room_incidents.quotes || ${last}::jsonb END`,
      },
    })
    .returning();
  if (!row) throw new Error('support: recording a room incident returned no row');
  return row;
}

const standing = eq(supportRoomIncidents.state, 'standing');

/** The incident whose explicit stop holds the agent in this thread, if one does: a complaint alone holds nothing (ISS-2138). */
export async function stoppedIn(roomId: string, thread: string): Promise<IncidentRow | null> {
  const [row] = await db
    .select()
    .from(supportRoomIncidents)
    .where(
      and(
        eq(supportRoomIncidents.roomId, roomId),
        eq(supportRoomIncidents.thread, thread),
        isNotNull(supportRoomIncidents.stoppedAt),
        standing,
      ),
    )
    .orderBy(desc(supportRoomIncidents.stoppedAt))
    .limit(1);
  return row ?? null;
}

/** The standing complaint of a thread, which a later line of the same thread joins rather than opening a second incident (ISS-2138). */
export async function standingComplaintIn(
  roomId: string,
  thread: string,
): Promise<IncidentRow | null> {
  const [row] = await db
    .select()
    .from(supportRoomIncidents)
    .where(
      and(
        eq(supportRoomIncidents.roomId, roomId),
        eq(supportRoomIncidents.thread, thread),
        eq(supportRoomIncidents.signal, ROOM_INCIDENT_CAREFUL),
        standing,
      ),
    )
    .orderBy(asc(supportRoomIncidents.createdAt))
    .limit(1);
  return row ?? null;
}

export async function addPostAnyway(id: string, post: RoomIncidentLine): Promise<void> {
  await db
    .update(supportRoomIncidents)
    .set({
      postsAnyway: sql`${supportRoomIncidents.postsAnyway} || ${JSON.stringify([post])}::jsonb`,
    })
    .where(eq(supportRoomIncidents.id, id));
}

export async function shownIncidents(roomIds?: readonly string[]): Promise<IncidentRow[]> {
  if (roomIds && roomIds.length === 0) return [];
  return db
    .select()
    .from(supportRoomIncidents)
    .where(
      and(
        roomIds ? inArray(supportRoomIncidents.roomId, [...roomIds]) : undefined,
        // a master's record that it is not about the agent takes it out of every brief (ISS-2283 c137)
        ne(supportRoomIncidents.state, 'settled'),
        or(
          and(
            standing,
            or(
              eq(supportRoomIncidents.signal, ROOM_INCIDENT_CAREFUL),
              isNotNull(supportRoomIncidents.stoppedAt),
            ),
          ),
          // columns named in full: the subquery's own table holds a room_id, a thread and a created_at too
          sql`COALESCE(support_room_incidents.resumed_at, support_room_incidents.created_at) > now() - interval '7 days'
            AND NOT EXISTS (SELECT 1 FROM support_actions a
               WHERE a.room_id = support_room_incidents.room_id
                 AND a.thread = support_room_incidents.thread
                 AND a.created_at > COALESCE(support_room_incidents.resumed_at, support_room_incidents.created_at)
                 AND (a.kind = 'reply' OR (a.kind = 'routed' AND a.tool = ${MASTER_POST})))`,
        ),
      ),
    )
    .orderBy(asc(supportRoomIncidents.createdAt));
}

const TELL_WINDOW_MS = 7 * 86_400_000;

export async function untoldIncidents(now: Date): Promise<IncidentRow[]> {
  return db
    .select()
    .from(supportRoomIncidents)
    .where(
      and(
        gt(supportRoomIncidents.createdAt, new Date(now.getTime() - TELL_WINDOW_MS)),
        or(
          isNull(supportRoomIncidents.toldInChatAt),
          sql`jsonb_array_length(${supportRoomIncidents.ownersTold}) = 0`,
          ne(
            sql`jsonb_array_length(${supportRoomIncidents.postsAnyway})`,
            supportRoomIncidents.postsTold,
          ),
        ),
      ),
    )
    .orderBy(asc(supportRoomIncidents.createdAt))
    .limit(100);
}

export async function incidentById(id: string): Promise<IncidentRow | null> {
  const [row] = await db
    .select()
    .from(supportRoomIncidents)
    .where(eq(supportRoomIncidents.id, id))
    .limit(1);
  return row ?? null;
}

export async function setTold(
  id: string,
  told: Partial<Pick<IncidentRow, 'ownersTold' | 'postsTold' | 'toldInChatAt' | 'threadLink'>>,
): Promise<void> {
  if (Object.keys(told).length === 0) return;
  await db.update(supportRoomIncidents).set(told).where(eq(supportRoomIncidents.id, id));
}

/** The incidents of these rooms recorded on or after `from`: an incident is recorded after the words it quotes. */
export async function incidentsSince(
  roomIds: readonly string[],
  from: Date,
): Promise<IncidentRow[]> {
  if (roomIds.length === 0) return [];
  return db
    .select()
    .from(supportRoomIncidents)
    .where(
      and(
        inArray(supportRoomIncidents.roomId, [...roomIds]),
        gte(supportRoomIncidents.createdAt, from),
      ),
    )
    .orderBy(asc(supportRoomIncidents.createdAt));
}

export async function incidentsOf(projectId: string, limit = 100): Promise<IncidentRow[]> {
  return db
    .select()
    .from(supportRoomIncidents)
    .where(eq(supportRoomIncidents.projectId, projectId))
    .orderBy(desc(supportRoomIncidents.createdAt))
    .limit(limit);
}

/** The incidents other projects of `projectId`'s organization recorded: those its own threads may hold. */
export async function siblingIncidentsOf(projectId: string, limit = 100): Promise<IncidentRow[]> {
  return db
    .select()
    .from(supportRoomIncidents)
    .where(
      and(
        ne(supportRoomIncidents.projectId, projectId),
        sql`${supportRoomIncidents.projectId} IN (SELECT p.id FROM projects p JOIN projects mine ON mine.org_id = p.org_id WHERE mine.id = ${projectId})`,
      ),
    )
    .orderBy(desc(supportRoomIncidents.createdAt))
    .limit(limit);
}

/** The word ends the standing incidents of the incident's own thread and no other thread of the room (ISS-2138). */
export async function resumeThread(
  room: Pick<IncidentRow, 'projectId' | 'rid' | 'thread'>,
  word: { word: string; wordBy: string | null; wordMessageId: string | null },
  now: Date,
): Promise<IncidentRow[]> {
  return db
    .update(supportRoomIncidents)
    .set({ ...word, state: 'resumed', resumedAt: now })
    .where(
      and(
        eq(supportRoomIncidents.projectId, room.projectId),
        eq(supportRoomIncidents.rid, room.rid),
        eq(supportRoomIncidents.thread, room.thread),
        standing,
      ),
    )
    .returning();
}

export async function incidentOwnersOf(projectId: string): Promise<string[]> {
  const bell = await ownerBellOf(projectId);
  const org = await db
    .select({ userId: organizationMembers.userId })
    .from(projects)
    .innerJoin(organizationMembers, eq(organizationMembers.orgId, projects.orgId))
    .where(and(eq(projects.id, projectId), eq(organizationMembers.role, 'owner')));
  return [...new Set([...(bell ? [bell] : []), ...org.map((o) => o.userId)])];
}

export const incidentView = (r: IncidentRow): RoomIncidentView => ({
  id: r.id,
  rid: r.rid,
  thread: r.thread,
  bindingId: r.bindingId,
  signal: r.signal,
  state: r.state,
  pauses: r.state === 'standing' && r.stoppedAt !== null,
  careful: r.state === 'standing' && r.signal === ROOM_INCIDENT_CAREFUL,
  stop:
    r.stoppedAt && r.stopMessageId
      ? {
          by: r.stoppedBy,
          messageId: r.stopMessageId,
          text: r.stopWord,
          at: r.stoppedAt.toISOString(),
        }
      : null,
  quotes: r.quotes,
  agentPosts: r.agentPosts,
  postsAnyway: r.postsAnyway,
  threadLink: r.threadLink,
  ownersTold: r.ownersTold,
  toldInChatAt: r.toldInChatAt?.toISOString() ?? null,
  word:
    r.word !== null && r.resumedAt
      ? { text: r.word, by: r.wordBy, messageId: r.wordMessageId, at: r.resumedAt.toISOString() }
      : null,
  settled:
    r.settledAt && r.settleReason !== null
      ? { reason: r.settleReason, by: r.settledBy, at: r.settledAt.toISOString() }
      : null,
  createdAt: r.createdAt.toISOString(),
});

/** The master's record that a standing incident with no stop is not about the agent (ISS-2283 c137). */
export async function settleIncident(
  id: string,
  settle: { settledBy: string | null; settleReason: string },
  now: Date,
): Promise<IncidentRow | null> {
  const [row] = await db
    .update(supportRoomIncidents)
    .set({ ...settle, state: 'settled', settledAt: now })
    .where(and(eq(supportRoomIncidents.id, id), standing, isNull(supportRoomIncidents.stoppedAt)))
    .returning();
  return row ?? null;
}

export async function stopThread(
  id: string,
  stop: { stoppedBy: string | null; stopMessageId: string; stopWord: string | null },
  now: Date,
): Promise<IncidentRow | null> {
  const [row] = await db
    .update(supportRoomIncidents)
    // a stop said after the master settled the incident makes it stand again; the settle stays on record
    .set({ ...stop, stoppedAt: now, state: 'standing' })
    .where(
      and(
        eq(supportRoomIncidents.id, id),
        inArray(supportRoomIncidents.state, ['standing', 'settled']),
        isNull(supportRoomIncidents.stoppedAt),
      ),
    )
    .returning();
  return row ?? null;
}
