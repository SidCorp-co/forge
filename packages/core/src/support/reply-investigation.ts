// An outcome post with no tool-backed investigation behind it (ISS-1535 part B, REQ-111; owner
// 2026-12-03: the agent answered "not checked" and "waiting" instead of working the case). Measured per
// room and named as the rule `no_investigation`; observe only: nothing is refused, folded or edited,
// and the agent decides what to do with what it is shown.
//
// An outcome post is a reply that asks the person nothing (no question mark: an ask that only the
// person can settle is the other legitimate end of a case). It is backed where, in its own turn, the
// session read live state or looked at a screen (`dated-reads.ts:stateRead`) or asked a master, or where
// a master's answer or facts were handed to the thread since the agent's previous post there. Only
// what the rows hold can be counted: a reply that names no turn is not counted, and a search or a thread
// read leaves no row, so a turn that only searched reads as not investigated here.

import { and, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { STATE_READ_TOOLS } from './dated-reads.js';

const USER_ROOM_KINDS = ['support', 'agent'] as const;

/** The tools whose act in a turn is an investigation besides a state read: a case said to a master. */
const ASKING_TOOLS = ['case_say'] as const;

/**
 * The `external_id` prefixes of a core `message_in` that hands a master's result into a thread as a
 * `note`: a followed item's result (`result.ts`, with its `result_told` act) and a case's answer
 * (`case-answer.ts`, tool `case_answered`). Each is a master's answer handed to the agent, so each
 * backs the outcome post that follows it, as a master's `ask` or `tell` does. Any other core note
 * (a reminder, a receipt) is not an answer and backs nothing.
 */
export const RESULT_HAND_IN_PREFIXES = { result: 'result:', caseAnswer: 'case-answer:' } as const;

/** The user rooms where an outcome post stood with no investigation behind it over `[since, until)`, by room name. */
export async function readUninvestigatedOutcomes(
  since: Date,
  until: Date,
  projectId: string | undefined,
  decisionPattern: string,
): Promise<Map<string, number>> {
  const tools = sql.join(
    [...STATE_READ_TOOLS, ...ASKING_TOOLS].map((t) => sql`${t}`),
    sql`, `,
  );
  const handIns = Object.values(RESULT_HAND_IN_PREFIXES).map((p) => sql`${`${p}%`}`);
  const rows = await db
    .select({ room: supportRooms.rid })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportActions.kind, 'reply'),
        inArray(supportRooms.kind, [...USER_ROOM_KINDS]),
        gte(supportActions.createdAt, since),
        lt(supportActions.createdAt, until),
        sql`${supportActions.turnId} IS NOT NULL`,
        sql`coalesce(${supportActions.input}->>'text', '') !~ ${decisionPattern}`,
        ...(projectId ? [eq(supportActions.projectId, projectId)] : []),
        sql`NOT exists (
          select 1 from support_actions t
          where t.session_id = ${supportActions.sessionId} and t.turn_id = ${supportActions.turnId}
            and t.id <> ${supportActions.id}
            and (t.kind = 'diagnose' or (t.kind = 'operation' and t.tool in (${tools}))))`,
        sql`NOT exists (
          select 1 from support_actions m
          where m.room_id = ${supportActions.roomId} and m.thread = ${supportActions.thread}
            and m.kind = 'message_in' and m.actor_kind = 'core'
            and (m.input->>'ask' is not null or m.input->>'tell' is not null
              or (m.input->>'note' is not null and m.external_id like any (array[${sql.join(handIns, sql`, `)}])))
            and m.delivered_at <= ${supportActions.createdAt}
            and m.delivered_at > coalesce((
              select max(p.created_at) from support_actions p
              where p.room_id = ${supportActions.roomId} and p.thread = ${supportActions.thread}
                and p.kind = 'reply' and p.created_at < ${supportActions.createdAt}), '-infinity'::timestamptz))`,
      ),
    );
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.room, (counts.get(r.room) ?? 0) + 1);
  return counts;
}
