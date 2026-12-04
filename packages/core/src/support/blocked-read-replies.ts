// A room agent that ends a turn on "cannot / look it up yourself" after a blocked read, with no ask of
// its master behind it (ISS-1561, owner ruling 2026-12-04; REQ-117). The master reaches deeper than the
// room agent (wider tools, a browser, the checkout, readable profiles, its earlier research), so a
// blocked read, a missing permission or "no doc in my sources" is the next round of the case
// (`support.case_say`), never the outcome. Measured per room and named `blocked_read_answer`;
// observe only: nothing is refused, folded or edited (prompt-is-a-map), and the daily run neither
// reopens nor sends an issue back for it.
//
// What the rows hold is all that can be counted: a thread search or a thread read leaves no row, so the
// part of the rule that says "search your own thread first" is taught (`guides/room-agent-guide.ts`,
// pinned by `blocked-read-replies.test.ts`) and not measured here. The words of a reply are matched in
// memory and never kept: a finding carries the room and a count.

import { and, eq, gte, lt, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';

/** The rule the daily run names these findings under. */
export const BLOCKED_READ_RULE = 'blocked_read_answer';

/** One reply of a user room and what its turn did, as the rows hold it. */
export interface BlockedReadTurn {
  room: string;
  text: string;
  /** The tools of the operations its own turn made. */
  tools: readonly string[];
  /** A master's answer or facts were handed to the thread since the agent's previous post there. */
  masterAnswered: boolean;
}

// "could not open / cannot reach / unable to read / blocked from my machine", "no doc in my sources",
// "look it up yourself", and the same in Vietnamese, the language the rooms write in.
const CANNOT =
  /\b(?:could not|couldn't|cannot|can't|can not|unable to|was blocked|blocked from)\b[^.\n]{0,80}\b(?:open|reach|read|access|find|look|see|check)|\bno (?:doc|docs|document|documentation)\b[^.\n]{0,40}\b(?:sources|project)|\b(?:look|check|find) (?:it )?(?:up )?(?:yourself|on your own)\b|không (?:thể|mở được|đọc được|truy cập được|tìm thấy)|tự (?:tra|tìm|xem|kiểm tra) (?:lại|giúp)?/i; // i18n-allow: the Vietnamese words a room writes

/** The acts that put a need to the master, or read what it answered: a case said, read or waited on. */
const CASE_TOOLS: readonly string[] = ['case_say', 'case_read', 'case_wait'];

/** Whether a reply says it cannot reach or find something, or sends the person to look it up. */
export const saysCannot = (text: string): boolean => CANNOT.test(text);

/** The rooms where such a reply stood with no ask of the master behind it, one finding per room. */
export function blockedReadFindings(
  turns: readonly BlockedReadTurn[],
): { room: string; rule: typeof BLOCKED_READ_RULE; detail: string }[] {
  const counts = new Map<string, number>();
  for (const t of turns) {
    if (t.masterAnswered || t.tools.some((x) => CASE_TOOLS.includes(x)) || !saysCannot(t.text))
      continue;
    counts.set(t.room, (counts.get(t.room) ?? 0) + 1);
  }
  return [...counts].map(([room, n]) => ({
    room,
    rule: BLOCKED_READ_RULE,
    detail: `${n} reply(ies) said it could not reach or find something, or sent the person to look it up, with no support.case_say behind it; a blocked read is a reason to ask with support.case_say, and a "cannot" is the conclusion after that case also came back unable`,
  }));
}

const USER_ROOM_KINDS = ['support', 'agent'] as const;

/** The replies of the user rooms over `[since, until)` with their turn's tools, for `blockedReadFindings`. */
export async function readBlockedReadTurns(
  projectId: string,
  since: Date,
  until: Date,
): Promise<BlockedReadTurn[]> {
  const rows = await db
    .select({
      room: supportRooms.rid,
      text: sql<string>`coalesce(${supportActions.input}->>'text', '')`,
      tools: sql<string[]>`coalesce(array(
        select t.tool from support_actions t
        where t.session_id = ${supportActions.sessionId} and t.turn_id = ${supportActions.turnId}
          and t.kind = 'operation' and t.tool is not null), '{}')`,
      masterAnswered: sql<boolean>`exists (
        select 1 from support_actions m
        where m.room_id = ${supportActions.roomId} and m.thread = ${supportActions.thread}
          and m.kind = 'message_in' and m.actor_kind = 'core'
          and (m.input->>'ask' is not null or m.input->>'tell' is not null)
          and m.delivered_at <= ${supportActions.createdAt}
          and m.delivered_at > coalesce((
            select max(p.created_at) from support_actions p
            where p.room_id = ${supportActions.roomId} and p.thread = ${supportActions.thread}
              and p.kind = 'reply' and p.created_at < ${supportActions.createdAt}), '-infinity'::timestamptz))`,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportActions.kind, 'reply'),
        eq(supportActions.projectId, projectId),
        sql`${supportRooms.kind} in (${sql.join(
          USER_ROOM_KINDS.map((k) => sql`${k}`),
          sql`, `,
        )})`,
        gte(supportActions.createdAt, since),
        lt(supportActions.createdAt, until),
        sql`${supportActions.turnId} IS NOT NULL`,
      ),
    );
  return rows;
}
