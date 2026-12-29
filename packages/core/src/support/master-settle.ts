// A master settles owed messages already answered in their thread with no post (ISS-2288 c43-c45, from ISS-2236);
// which to settle is the master's judgement, taught in its guide, and a person may reopen a settle.

import type {
  SupportMasterSettleReopenRequest,
  SupportMasterSettleRequest,
} from '@forge/contracts/support-channel';
import { and, asc, eq, inArray, or, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { roomMessagesOwed } from './master-voice-owed.js';
import { noticeStandingRefusal } from './notice-standing.js';
import { no, type Outcome } from './outcome.js';
import { waitRecordCitesPost } from './owner-wait-asked.js';
import { OWNER_WAIT_TOOL } from './owner-wait-surface.js';
import { isCheckThread } from './rules.js';
import { insertAction } from './store.js';
import { MASTER_POST, MASTER_SETTLE } from './thread-answer.js';

type Actor = { userId: string; projectId: string };
const NOTHING = 'Nothing was settled and nothing was posted.';

export interface MasterSettleRead {
  id: string;
  rid: string;
  thread: string;
  messages: string[];
  answer: string;
  reason: string;
  by: string;
  at: string;
  reopened: { by: string; at: string; reason: string } | null;
}

/** Whether the room holds `answer` in `thread`; for a check notice, in any thread of the room, since the notice was told where the project posts (FB-1503). */
async function chatMessageHeldInThread(
  rid: string,
  thread: string,
  answer: string,
): Promise<{ at: Date } | null> {
  const anyThread = isCheckThread(thread);
  const [row] = await db
    .select({ at: supportActions.createdAt })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportRooms.rid, rid),
        eq(supportActions.externalId, answer),
        anyThread ? undefined : or(eq(supportActions.thread, thread), sql`${answer} = ${thread}`),
      ),
    )
    .limit(1);
  return row ?? null;
}

/**
 * c53: where `answer` is no message of the thread, it still answers when each named message is a told wait on
 * the owner whose own record cites `answer` and Forge holds `answer` as a master's post, in any room or thread.
 */
async function citedAskOutsideThread(
  named: readonly string[],
  answer: string,
): Promise<{ at: Date } | { refusal: string }> {
  const rows = await db
    .select({
      id: supportActions.id,
      tool: supportActions.tool,
      wait: sql<string | null>`${supportActions.input}->>'wait'`,
      note: sql<string | null>`${supportActions.input}->>'note'`,
    })
    .from(supportActions)
    .where(inArray(supportActions.id, [...named]));
  for (const id of named) {
    const row = rows.find((r) => r.id === id);
    if (row?.tool !== OWNER_WAIT_TOOL || !row.wait) return { refusal: 'no_wait' };
    const cites = await waitRecordCitesPost({ id: row.wait, ask: row.note ?? '' }, answer);
    if (cites !== 'cited')
      return {
        refusal:
          cites === 'no_post'
            ? 'no_post'
            : `message ${answer} is a master's post, but the record of wait ${row.wait} (its question, or a decision on its issue) does not cite it`,
      };
  }
  const [post] = await db
    .select({ at: supportActions.createdAt })
    .from(supportActions)
    .where(and(eq(supportActions.tool, MASTER_POST), eq(supportActions.externalId, answer)))
    .orderBy(asc(supportActions.createdAt))
    .limit(1);
  return post ? { at: post.at } : { refusal: 'no_post' };
}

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
  const inThread = await chatMessageHeldInThread(input.rid, input.thread, input.answer);
  const cited = inThread ? null : await citedAskOutsideThread(named, input.answer);
  const told = inThread ?? (cited && 'at' in cited ? cited : null);
  if (!told) {
    const why =
      cited && 'refusal' in cited && cited.refusal.includes(' ') ? `${cited.refusal}; ` : '';
    return no(
      'SUPPORT_MASTER_SETTLE_ANSWER_UNKNOWN',
      '/answer',
      `${why}the record holds no message ${input.answer} ${isCheckThread(input.thread) ? 'in any thread' : `in thread ${input.thread}`} of room ${input.rid}: name the chat message id of the post that ${isCheckThread(input.thread) ? "told the check notice, in whichever thread of the room it is (your post's reply names it as `messageId`)" : "answered them, in that thread (the thread reader lists each line's id: GET /api/projects/:id/support/master-posts/threads/<thread>?rid=<room>)"}. A wait on the owner handed to you is settled by a master's post in another room or thread only where the wait's own record (its question, or a decision on its issue) cites that post's message id. ${NOTHING}`,
    );
  }
  const standing = isCheckThread(input.thread)
    ? await noticeStandingRefusal(input.rid, input.thread, told.at)
    : null;
  if (standing) return standing;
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

export async function settlesOfThreadNewestFirst(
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

export interface OwedListed {
  id: string;
  rid: string;
  thread: string;
  message: string | null;
  author: string | null;
  text: string;
  at: string;
  core: boolean;
  answeredBy?: { project: string; at: string };
  claimedBy?: string[];
  undeliverable?: string;
}

// the pass line names only the newest owed messages; this lists every one, oldest first (ISS-2193 c1)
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
      ...(m.undeliverable ? { undeliverable: m.undeliverable } : {}),
    }));
}
