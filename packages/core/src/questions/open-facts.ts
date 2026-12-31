import { questionDecisionId } from '@forge/contracts/needs-you-decisions';
import { and, eq, gt, inArray, isNotNull, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { db } from '../db/client.js';
import { conversationAsks } from '../db/schema-conversation-tree.js';
import { conversations } from '../db/schema-conversations.js';
import { agentQuestions, type QuestionStep } from '../db/schema-questions.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { type AskedReply, askedReplyOf } from './asked-reply.js';

export const QUESTION_ASKED_TOOL = 'question_asked';

export interface QuestionAsked {
  at: string;
  rid: string;
  thread: string;
  messageId: string | null;
  to: string | null;
  ask?: string;
  replied: boolean;
  reply?: AskedReply;
}

export interface QuestionFacts {
  ageHours: number;
  duplicateOf: string | null;
  owedBy: 'person' | 'master_or_peer' | 'machine';
  namedDecider: boolean;
  onIssue: boolean;
  heardSince: number | null;
  asked: QuestionAsked | null;
}

const OWED = { human: 'person', master_or_peer: 'master_or_peer', machine: 'machine' } as const;

export const foldedWords = (step: Pick<QuestionStep, 'prompt' | 'plain'> | undefined): string =>
  (step?.plain?.trim() || step?.prompt || '').toLowerCase().replace(/\s+/g, ' ').trim();

interface Candidate {
  id: string;
  createdAt: Date;
  words: string;
  /** The chat thread the question was put to the person in (`rid` and `tmid`), where it was: one matter asked twice there is one ask. */
  thread?: string | null;
}

export function duplicatesOf(candidates: readonly Candidate[]): Map<string, string> {
  const firstByWords = new Map<string, Candidate>();
  const firstByThread = new Map<string, Candidate>();
  const dup = new Map<string, string>();
  const ordered = [...candidates].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id),
  );
  for (const c of ordered) {
    const first =
      (c.words ? firstByWords.get(c.words) : undefined) ??
      (c.thread ? firstByThread.get(c.thread) : undefined);
    if (first) dup.set(c.id, first.id);
    else {
      if (c.words) firstByWords.set(c.words, c);
      if (c.thread) firstByThread.set(c.thread, c);
    }
  }
  return dup;
}

/** Each open question of `ids` with its facts; a question no longer open carries none. */
export async function questionFactsOf(
  projectId: string,
  ids: readonly string[],
  now: Date = new Date(),
): Promise<Map<string, QuestionFacts>> {
  const out = new Map<string, QuestionFacts>();
  if (ids.length === 0) return out;
  const open = await db
    .select({
      id: agentQuestions.id,
      createdAt: agentQuestions.createdAt,
      blockerKind: agentQuestions.blockerKind,
      askedOf: agentQuestions.askedOfUserId,
      issueId: agentQuestions.issueId,
      tmid: agentQuestions.deciderThreadTmid,
      rid: agentQuestions.deciderThreadRid,
      step: sql<QuestionStep | null>`${agentQuestions.steps} -> -1`,
    })
    .from(agentQuestions)
    .where(and(eq(agentQuestions.projectId, projectId), eq(agentQuestions.status, 'open')));
  const duplicates = duplicatesOf(
    open.map((q) => ({
      id: q.id,
      createdAt: q.createdAt,
      words: foldedWords(q.step ?? undefined),
      thread: q.tmid ? `${q.rid ?? ''}\u0000${q.tmid}` : null,
    })),
  );
  const wanted = new Set(ids);
  const asked = await questionAsksOf(ids.filter((id) => open.some((q) => q.id === id)));
  for (const q of open) {
    if (!wanted.has(q.id)) continue;
    const heard = q.tmid
      ? ((
          await db
            .select({ n: sql<number>`count(*)::int` })
            .from(supportActions)
            .where(
              and(
                eq(supportActions.projectId, projectId),
                eq(supportActions.kind, 'message_in'),
                eq(supportActions.actorKind, 'member'),
                eq(supportActions.thread, q.tmid),
                gt(supportActions.createdAt, q.createdAt),
              ),
            )
        )[0]?.n ?? 0)
      : null;
    out.set(q.id, {
      ageHours: Math.max(0, Math.floor((now.getTime() - q.createdAt.getTime()) / 3_600_000)),
      duplicateOf: duplicates.get(q.id) ?? null,
      owedBy: OWED[q.blockerKind],
      namedDecider: q.askedOf !== null,
      onIssue: q.issueId !== null,
      heardSince: heard === null ? null : Number(heard),
      asked: asked.get(q.id) ?? null,
    });
  }
  return out;
}

export async function askableQuestion(
  projectId: string,
  id: string,
): Promise<'open' | 'other_project' | 'not_open' | 'none'> {
  const [q] = await db
    .select({ projectId: agentQuestions.projectId, status: agentQuestions.status })
    .from(agentQuestions)
    .where(eq(agentQuestions.id, id))
    .limit(1);
  if (!q) return 'none';
  if (q.projectId !== projectId) return 'other_project';
  return q.status === 'open' ? 'open' : 'not_open';
}

// support's tool names (`owner-wait-surface.ts`, `thread-answer.ts`), read here as written: support imports this module
const OWNER_WAIT_TOOL = 'owner_wait_surface';
const MASTER_POST = 'master_post';
const MASTER_SETTLE = 'master_settle';

// ISS-2282 c50: the master post naming a question's told wait in `answers`, or the post a settle of it names, asked it
async function raisedWaitsOf(questionIds: readonly string[]) {
  const wait = alias(supportActions, 'told_wait');
  const raise = alias(supportActions, 'wait_raise');
  const post = alias(supportActions, 'asking_post');
  const waitOf = sql<string>`split_part(${wait.input}->>'wait', '#', 1)`;
  const rows = await db
    .select({
      wait: waitOf,
      rid: supportRooms.rid,
      thread: post.thread,
      at: post.createdAt,
      messageId: post.externalId,
    })
    .from(wait)
    .innerJoin(
      raise,
      and(
        sql`COALESCE(${raise.input}->'answers', '[]'::jsonb) ? ${wait.id}::text`,
        gt(raise.createdAt, wait.createdAt),
        or(
          and(eq(raise.tool, MASTER_POST), isNotNull(raise.externalId)),
          and(eq(raise.tool, MASTER_SETTLE), sql`${raise.output}->'reopened' IS NULL`),
        ),
      ),
    )
    .innerJoin(
      post,
      and(
        eq(post.tool, MASTER_POST),
        sql`${post.externalId} = CASE WHEN ${raise.tool} = ${MASTER_SETTLE} THEN ${raise.input}->>'answer' ELSE ${raise.externalId} END`,
        sql`COALESCE(${post.input}->>'for', ${post.projectId}::text) = COALESCE(${wait.input}->>'for', ${wait.projectId}::text)`,
      ),
    )
    .innerJoin(supportRooms, eq(supportRooms.id, post.roomId))
    .where(
      and(eq(wait.tool, OWNER_WAIT_TOOL), inArray(waitOf, questionIds.map(questionDecisionId))),
    );
  const byWait = new Map(questionIds.map((id) => [questionDecisionId(id), id]));
  return rows.flatMap((r) => {
    const of = byWait.get(r.wait);
    return of ? [{ ...r, of }] : [];
  });
}

async function treeAsksOf(questionIds: readonly string[]) {
  const rows = await db
    .select({
      of: sql<string>`${conversationAsks.questionId}::text`,
      ask: conversationAsks.id,
      state: conversationAsks.state,
      to: sql<string>`COALESCE(${conversationAsks.personLabel}, ${conversationAsks.personKey})`,
      at: sql<Date>`COALESCE(${conversationAsks.sentAt}, ${conversationAsks.reservedAt})`.mapWith(
        (v: string | Date) => new Date(v),
      ),
      venue: conversations.externalId,
      adapter: conversations.adapter,
      messageId: sql<string | null>`COALESCE(
        (SELECT m.external_id FROM conversation_messages m WHERE m.id = ${conversationAsks.sentMessageId}),
        (SELECT p.external_id FROM support_actions p WHERE p.tool = ${MASTER_POST} AND p.input->>'ask' = ${conversationAsks.id}::text LIMIT 1))`,
    })
    .from(conversationAsks)
    .innerJoin(conversations, eq(conversations.id, conversationAsks.conversationId))
    .where(
      and(
        inArray(conversationAsks.questionId, [...questionIds]),
        inArray(conversationAsks.state, ['reserved', 'sent', 'answered']),
      ),
    );
  return rows.map((r) => {
    // a chat thread's venue is `<namespace> <rid> <thread>` (`support/rules.ts:supportVenueId`)
    const parts = r.adapter === 'rocketchat' ? r.venue.split(' ') : [];
    const [rid, thread] = parts.length >= 3 ? parts.slice(-2) : [r.venue, r.venue];
    return { ...r, rid: rid as string, thread: thread as string };
  });
}

async function postedToOf(messageIds: readonly string[]): Promise<Map<string, string>> {
  if (messageIds.length === 0) return new Map();
  const posts = await db
    .select({
      messageId: supportActions.externalId,
      text: sql<string | null>`${supportActions.input}->>'text'`,
      to: conversationAsks.personLabel,
    })
    .from(supportActions)
    .leftJoin(conversationAsks, sql`${conversationAsks.id}::text = ${supportActions.input}->>'ask'`)
    .where(
      and(
        eq(supportActions.tool, MASTER_POST),
        inArray(supportActions.externalId, [...messageIds]),
      ),
    );
  const out = new Map<string, string>();
  for (const p of posts) {
    const mentioned = p.text?.match(/@([A-Za-z0-9._-]+)/)?.[1];
    const to =
      p.to ?? (mentioned && mentioned !== 'all' && mentioned !== 'here' ? `@${mentioned}` : null);
    if (p.messageId && to) out.set(p.messageId, to);
  }
  return out;
}

export async function questionAsksOf(
  questionIds: readonly string[],
): Promise<Map<string, QuestionAsked>> {
  const out = new Map<string, QuestionAsked>();
  if (questionIds.length === 0) return out;
  const named = await db
    .select({
      of: sql<string>`${supportActions.input}->>'of'`,
      roomId: supportActions.roomId,
      rid: sql<string>`COALESCE(${supportActions.input}->>'rid', ${supportRooms.rid})`,
      thread: supportActions.thread,
      at: supportActions.createdAt,
      messageId: sql<string | null>`${supportActions.output}->>'messageId'`,
      to: sql<string | null>`${supportActions.input}->>'to'`,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportActions.tool, QUESTION_ASKED_TOOL),
        inArray(sql`${supportActions.input}->>'of'`, [...questionIds]),
      ),
    )
    .orderBy(supportActions.createdAt);
  const tree = await treeAsksOf(questionIds);
  const raised = await raisedWaitsOf(questionIds);
  const postedTo = await postedToOf([
    ...new Set([...named, ...raised].flatMap((m) => (m.messageId ? [m.messageId] : []))),
  ]);
  const marks = [
    ...named,
    ...raised.map((r) => ({ ...r, to: null })),
    ...tree.map((t) => ({ ...t, ask: t.ask })),
  ].sort((a, b) => a.at.getTime() - b.at.getTime());
  // an outstanding tree ask is the question's ask while it stands; else the first post that put it
  const outstanding = (m: (typeof marks)[number]) =>
    'state' in m && (m.state === 'reserved' || m.state === 'sent');
  for (const m of [...marks.filter(outstanding), ...marks.filter((x) => !outstanding(x))]) {
    if (out.has(m.of) || (!m.messageId && !('ask' in m))) continue;
    const reply = m.messageId ? await askedReplyOf({ ...m, messageId: m.messageId }) : null;
    out.set(m.of, {
      at: m.at.toISOString(),
      rid: m.rid,
      thread: m.thread,
      messageId: m.messageId,
      to: m.to ?? (m.messageId ? (postedTo.get(m.messageId) ?? null) : null),
      ...('ask' in m && m.ask ? { ask: m.ask } : {}),
      replied: Boolean(reply),
      ...(reply ? { reply } : {}),
    });
  }
  return out;
}

export async function withFacts<T extends { id: string; projectId: string; status: string }>(
  rows: T[],
): Promise<Array<T & { facts: QuestionFacts | null }>> {
  const project = rows.find((r) => r.status === 'open')?.projectId;
  const facts = project
    ? await questionFactsOf(
        project,
        rows.filter((r) => r.status === 'open').map((r) => r.id),
      )
    : new Map<string, QuestionFacts>();
  return rows.map((r) => ({ ...r, facts: facts.get(r.id) ?? null }));
}
