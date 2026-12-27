// Whether an ask a master put to a person was answered since, and where the record holds the answer.

import { and, eq, gt, or, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { supportRoomDecisions } from '../db/schema-support-decisions.js';
import { ofResolvedCase, ofSettledQuestion } from './master-voice-owed.js';

interface AskMark {
  projectId: string;
  rid: string;
  thread: string;
  at: Date;
  of?: string | null;
  postedThread?: string | null;
  postedRid?: string | null;
}

export async function answeredSince(m: AskMark): Promise<boolean> {
  return (await answerTo(m)) !== null;
}

export async function answerTo(m: AskMark): Promise<string | null> {
  const reply =
    (await replyTo(m.rid, m.thread, m.at)) ??
    (m.postedThread ? await replyTo(m.postedRid ?? m.rid, m.postedThread, m.at) : null);
  if (reply) return reply;
  if (m.of && (await questionOrCaseSettled(m.of)))
    return `the question or case behind message ${m.of} is settled`;
  const [decided] = await db
    .select({
      id: supportRoomDecisions.id,
      ref: supportRoomDecisions.messageRef,
      at: supportRoomDecisions.createdAt,
    })
    .from(supportRoomDecisions)
    .where(
      and(
        eq(supportRoomDecisions.projectId, m.projectId),
        gt(supportRoomDecisions.createdAt, m.at),
        sql`${supportRoomDecisions.messageRef} LIKE ${`${(m.postedRid ?? m.rid).replace(/[\\%_]/g, '\\$&')}/%`}`,
      ),
    )
    .limit(1);
  return decided
    ? `room decision ${decided.id} (message ${decided.ref}, ${decided.at.toISOString()})`
    : null;
}

async function replyTo(rid: string, thread: string, at: Date): Promise<string | null> {
  const [reply] = await db
    .select({
      message: supportActions.externalId,
      who: supportActions.actorLabel,
      at: supportActions.createdAt,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(memberWroteAfter(rid, thread, at))
    .orderBy(supportActions.createdAt)
    .limit(1);
  return reply
    ? `message ${reply.message ?? '(no id)'} of ${reply.who ?? 'a member'} at ${reply.at.toISOString()} in thread ${thread} of room ${rid}`
    : null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function questionOrCaseSettled(of: string): Promise<boolean> {
  if (!UUID.test(of)) return false;
  const [row] = await db
    .select({ id: supportActions.id })
    .from(supportActions)
    .where(and(eq(supportActions.id, of), or(ofSettledQuestion, ofResolvedCase)))
    .limit(1);
  return Boolean(row);
}

export async function repliedSince(rid: string, thread: string, at: Date): Promise<boolean> {
  const [replied] = await db
    .select({ id: supportActions.id })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(memberWroteAfter(rid, thread, at))
    .limit(1);
  return Boolean(replied);
}

const memberWroteAfter = (rid: string, thread: string, at: Date) =>
  and(
    eq(supportRooms.rid, rid),
    eq(supportActions.thread, thread),
    eq(supportActions.kind, 'message_in'),
    eq(supportActions.actorKind, 'member'),
    gt(supportActions.createdAt, at),
  );
