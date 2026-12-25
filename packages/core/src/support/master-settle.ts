// A master settles owed messages with no post (ISS-2288 c43-c45, from ISS-2236): a message of its own project's
// owed list in one thread, already answered there (by anyone: another agent of the room, a person, the master's own
// earlier post), is settled by a record naming the messages, the message that answered them and why. Nothing goes
// to the room. The settle is one row of the thread (tool `master_settle`), read by every reader of "answered"
// through `thread-answer.ts`; it is listed on the thread with who settled it and why, and a person reopens it, after
// which the messages are owed again. Which to settle and when is the master's judgement, taught in its guide.

import type {
  SupportMasterSettleReopenRequest,
  SupportMasterSettleRequest,
} from '@forge/contracts/support-channel';
import { and, asc, eq, inArray, or, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { roomMessagesOwed } from './master-voice-owed.js';
import { no, type Outcome } from './outcome.js';
import { insertAction } from './store.js';
import { MASTER_SETTLE } from './thread-answer.js';

type Actor = { userId: string; projectId: string };
const NOTHING = 'Nothing was settled and nothing was posted.';

/** A settle as the thread's record shows it. */
export interface MasterSettleRead {
  id: string;
  rid: string;
  thread: string;
  /** The owed messages it settled. */
  messages: string[];
  /** The chat message of the thread that answered them. */
  answer: string;
  reason: string;
  by: string;
  at: string;
  reopened: { by: string; at: string; reason: string } | null;
}

/** The record rows of `rid` holding chat message `answer` in `thread` (its own first message included). */
async function answerHeld(rid: string, thread: string, answer: string): Promise<boolean> {
  const [row] = await db
    .select({ id: supportActions.id })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportRooms.rid, rid),
        eq(supportActions.externalId, answer),
        or(eq(supportActions.thread, thread), sql`${answer} = ${thread}`),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/** Settles the named owed messages of the caller's project in one thread, posting nothing. */
export async function settleOwed(
  actor: Actor,
  input: SupportMasterSettleRequest,
): Promise<Outcome<{ settle: string; settled: string[]; stillOwed: string[] }>> {
  const owed = (await roomMessagesOwed(actor.projectId)).filter(
    (m) => m.rid === input.rid && m.thread === input.thread,
  );
  const owedIds = new Set(owed.map((m) => m.id));
  const named = [...new Set(input.messages)];
  const notOwed = named.filter((id) => !owedIds.has(id));
  if (notOwed.length > 0) {
    return no(
      'SUPPORT_MASTER_SETTLE_NOT_OWED',
      '/messages',
      `${notOwed.join(', ')} ${notOwed.length === 1 ? 'is' : 'are'} not owed to your project in thread ${input.thread} of room ${input.rid}: another project's message, one the receiver placed on no project, one already settled, or one of another thread. Settle only ids your owed line lists for this thread${owed.length ? ` (owed here now: ${owed.map((m) => m.id).join(', ')})` : ' (none is owed here now)'}. ${NOTHING}`,
    );
  }
  if (!(await answerHeld(input.rid, input.thread, input.answer))) {
    return no(
      'SUPPORT_MASTER_SETTLE_ANSWER_UNKNOWN',
      '/answer',
      `the record holds no message ${input.answer} in thread ${input.thread} of room ${input.rid}: name the chat message id of the post in that thread that answered them (the thread reader lists each line's id). ${NOTHING}`,
    );
  }
  const [first] = await db
    .select({ roomId: supportActions.roomId, projectId: supportActions.projectId })
    .from(supportActions)
    .where(inArray(supportActions.id, named))
    .orderBy(asc(supportActions.createdAt))
    .limit(1);
  if (!first) throw new Error(`the owed messages ${named.join(', ')} have no record row`);
  const row = await insertAction({
    roomId: first.roomId,
    projectId: first.projectId,
    conversationId: null,
    thread: input.thread,
    kind: 'routed',
    actorKind: 'session',
    tool: MASTER_SETTLE,
    input: {
      answers: named,
      answer: input.answer,
      reason: input.reason,
      by: actor.userId,
      voice: 'master',
      for: actor.projectId,
    },
  });
  if (!row)
    throw new Error(`the settle in thread ${input.thread} of room ${input.rid} was not recorded`);
  const settled = new Set(named);
  return {
    ok: true,
    value: {
      settle: row.id,
      settled: named,
      stillOwed: owed.filter((m) => !settled.has(m.id)).map((m) => m.id),
    },
  };
}

const ofProject = (projectId: string) =>
  sql`COALESCE(${supportActions.input}->>'for', ${supportActions.projectId}::text) = ${projectId}`;

type Input = { answers?: unknown; answer?: unknown; reason?: unknown; by?: unknown };
type Reopened = { by: string; at: string; reason: string };

/** The settles of `projectId` in one thread, newest first: what the thread's record shows of them. */
export async function settlesOf(
  projectId: string,
  rid: string,
  thread: string,
): Promise<MasterSettleRead[]> {
  const rows = await db
    .select({
      id: supportActions.id,
      thread: supportActions.thread,
      input: supportActions.input,
      output: supportActions.output,
      at: supportActions.createdAt,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportRooms.rid, rid),
        eq(supportActions.thread, thread),
        eq(supportActions.kind, 'routed'),
        eq(supportActions.tool, MASTER_SETTLE),
        ofProject(projectId),
      ),
    )
    .orderBy(sql`${supportActions.createdAt} DESC`);
  return rows.map((r) => {
    const i = (r.input ?? {}) as Input;
    const reopened = ((r.output ?? {}) as { reopened?: Reopened }).reopened ?? null;
    return {
      id: r.id,
      rid,
      thread: r.thread ?? thread,
      messages: Array.isArray(i.answers) ? i.answers.map(String) : [],
      answer: String(i.answer ?? ''),
      reason: String(i.reason ?? ''),
      by: String(i.by ?? ''),
      at: r.at.toISOString(),
      reopened,
    };
  });
}

/** A person takes a settle back: its messages are owed again, and the reopen is kept on it with who and why. */
export async function reopenSettle(
  actor: Actor,
  settleId: string,
  input: SupportMasterSettleReopenRequest,
  now: Date = new Date(),
): Promise<Outcome<{ settle: string; owedAgain: string[] }>> {
  const [row] = await db
    .select({ input: supportActions.input, output: supportActions.output })
    .from(supportActions)
    .where(
      and(
        eq(supportActions.id, settleId),
        eq(supportActions.tool, MASTER_SETTLE),
        ofProject(actor.projectId),
      ),
    )
    .limit(1);
  if (!row || ((row.output ?? {}) as { reopened?: unknown }).reopened) {
    return no(
      'SUPPORT_MASTER_SETTLE_UNKNOWN',
      '/settle',
      row
        ? `settle ${settleId} was already reopened. Nothing was changed.`
        : `${settleId} is no settle of this project: the thread's settles are listed at GET /api/projects/:id/support/master-settles?rid=<room>&thread=<thread>. Nothing was changed.`,
    );
  }
  const reopened: Reopened = { by: actor.userId, at: now.toISOString(), reason: input.reason };
  await db
    .update(supportActions)
    .set({
      output: sql`COALESCE(${supportActions.output}, '{}'::jsonb) || jsonb_build_object('reopened', ${JSON.stringify(reopened)}::jsonb)`,
    })
    .where(eq(supportActions.id, settleId));
  const answers = ((row.input ?? {}) as Input).answers;
  return {
    ok: true,
    value: { settle: settleId, owedAgain: Array.isArray(answers) ? answers.map(String) : [] },
  };
}

/** One owed message as the owed door lists it. */
export interface OwedListed {
  id: string;
  rid: string;
  thread: string;
  /** The chat message id. */
  message: string | null;
  author: string | null;
  /** Its first words. */
  text: string;
  at: string;
  core: boolean;
  answeredBy?: { project: string; at: string };
  claimedBy?: string[];
}

/**
 * Every message owed to `projectId`'s master, oldest first, optionally of one room or one thread (ISS-2193 c1): the
 * pass line names only the newest, and this is where every older one is read, each with its id to answer or settle.
 */
export async function owedListOf(
  projectId: string,
  where: { rid?: string | undefined; thread?: string | undefined },
): Promise<OwedListed[]> {
  return (await roomMessagesOwed(projectId))
    .filter(
      (m) => (!where.rid || m.rid === where.rid) && (!where.thread || m.thread === where.thread),
    )
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
    .map((m) => ({
      id: m.id,
      rid: m.rid,
      thread: m.thread,
      message: m.messageId,
      author: m.author,
      text: m.text.length > 200 ? `${m.text.slice(0, 199)}…` : m.text,
      at: m.createdAt.toISOString(),
      core: Boolean(m.core),
      ...(m.answeredBy ? { answeredBy: m.answeredBy } : {}),
      ...(m.claimedBy?.length ? { claimedBy: m.claimedBy } : {}),
    }));
}
