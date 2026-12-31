// A case chains the messages that belong to it (ISS-1717, owner ruling 2026-12-09: related messages
// are linked in cases, with no store of their own). The link is the agent's own `case_say` from a thread
// (`case-act.ts:recordHandOn`, the record `case-answer.ts:askingThread` reads too); what a person writes
// in a linked thread afterwards is read back with the case, as part of its timeline, from the thread's
// own recorded messages. Nothing is copied: the thread stays the one record of what was written.

import type { CaseRoomMessage } from '@forge/contracts/cases';
import { and, asc, desc, eq, gt, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { markUntrusted } from '../lib/untrusted-text.js';

/** How many linked threads and how many messages of each a read shows, and how long a line may be. */
const THREADS = 5;
const MESSAGES = 20;
const LINE = 400;

export interface LinkedThread {
  thread: string;
  rid: string;
  linkedAt: string;
  /** What members wrote there since the link, oldest first, in an untrusted frame. */
  messages: { at: string; from: string; text: string }[];
}

/** The threads a room agent linked to `caseId`, newest link last, with what members wrote in each since it was linked. */
export async function linkedThreadsOf(caseId: string): Promise<LinkedThread[]> {
  const links = await db
    .select({
      roomId: supportActions.roomId,
      thread: supportActions.thread,
      rid: supportRooms.rid,
      linkedAt: sql<Date>`min(${supportActions.createdAt})`,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportActions.kind, 'operation'),
        eq(supportActions.tool, 'case_say'),
        sql`${supportActions.output} ->> 'case' = ${caseId}`,
      ),
    )
    .groupBy(supportActions.roomId, supportActions.thread, supportRooms.rid)
    .orderBy(sql`min(${supportActions.createdAt})`)
    .limit(THREADS);
  const out: LinkedThread[] = [];
  for (const l of links) {
    const linkedAt = new Date(l.linkedAt);
    const rows = await db
      .select({
        at: supportActions.createdAt,
        who: supportActions.actorLabel,
        key: supportActions.actorKey,
        input: supportActions.input,
      })
      .from(supportActions)
      .where(
        and(
          eq(supportActions.roomId, l.roomId),
          eq(supportActions.thread, l.thread),
          eq(supportActions.kind, 'message_in'),
          eq(supportActions.actorKind, 'member'),
          gt(supportActions.createdAt, linkedAt),
        ),
      )
      .orderBy(asc(supportActions.createdAt))
      .limit(MESSAGES);
    out.push({
      thread: l.thread,
      rid: l.rid,
      linkedAt: linkedAt.toISOString(),
      messages: rows.map((r) => ({
        at: r.at.toISOString(),
        from: r.who ?? r.key ?? 'a member',
        text: markUntrusted(
          String((r.input as { text?: unknown } | null)?.text ?? '').slice(0, LINE),
          {
            source: 'a member of the thread',
          },
        ),
      })),
    });
  }
  return out;
}

export async function originIn(
  room: { id: string; rid: string },
  thread: string,
): Promise<CaseRoomMessage | undefined> {
  const [said] = await db
    .select({ message: supportActions.externalId })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.roomId, room.id),
        eq(supportActions.thread, thread),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
        sql`${supportActions.input} ->> 'bot' IS NULL`,
        sql`${supportActions.input} ->> 'context' IS NULL`,
        sql`${supportActions.input} ->> 'editOf' IS NULL`,
      ),
    )
    .orderBy(desc(supportActions.createdAt))
    .limit(1);
  return said?.message ? { rid: room.rid, thread, message: said.message } : undefined;
}
