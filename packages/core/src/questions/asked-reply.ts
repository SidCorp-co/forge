// ISS-2288 c138: the asked person is read from the post's tree ask or its mentions; with neither, any member's line counts.
// ISS-2395 c13, c14: a reply quotes the ask, follows it with no post of Forge's voice between, or is placed on its point.
// ISS-2395 c15: one that only follows it counts where it is about the ask: no other issue named, and short or on its words.

import { and, asc, eq, gt, inArray, isNotNull, ne, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { db } from '../db/client.js';
import { conversationAsks, conversationPlacements } from '../db/schema-conversation-tree.js';
import { conversationMessages } from '../db/schema-conversations.js';
import type { QuestionStep } from '../db/schema-questions.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { citedChatIds } from '../lib/chat-ids.js';

const MASTER_POST = 'master_post';

export interface AskedReply {
  message: string;
  by: string | null;
}

export interface AskedReplyRead {
  reply: AskedReply | null;
  replied: boolean;
  keptAgainst: string[];
}

export const keptAgainstOf = (steps: readonly Pick<QuestionStep, 'kept'>[] | null): string[] => [
  ...new Set((steps ?? []).flatMap((s) => (s.kept ? citedChatIds(s.kept.reason) : []))),
];

async function askedPersonOf(
  messageId: string,
): Promise<{ keys: string[]; labels: string[]; nodes: string[]; text: string }> {
  const [post, asks] = await Promise.all([
    db
      .select({ input: supportActions.input })
      .from(supportActions)
      .where(and(eq(supportActions.tool, MASTER_POST), eq(supportActions.externalId, messageId)))
      .limit(1),
    db
      .select({
        key: conversationAsks.personKey,
        label: conversationAsks.personLabel,
        node: conversationAsks.nodeId,
      })
      .from(conversationAsks)
      .innerJoin(conversationMessages, eq(conversationMessages.id, conversationAsks.sentMessageId))
      .where(eq(conversationMessages.externalId, messageId)),
  ]);
  const text = (post[0]?.input as { text?: unknown } | null)?.text;
  const mentioned = typeof text === 'string' ? [...text.matchAll(/@([A-Za-z0-9._-]+)/g)] : [];
  return {
    keys: asks.flatMap((a) =>
      a.key.startsWith('ext:') ? [a.key.split(':').slice(2).join(':')] : [],
    ),
    labels: [
      ...asks.flatMap((a) => (a.label ? [a.label] : [])),
      ...mentioned.map((m) => m[1] as string).filter((n) => n !== 'all' && n !== 'here'),
    ],
    nodes: asks.flatMap((a) => (a.node ? [a.node] : [])),
    text: typeof text === 'string' ? text : '',
  };
}

const ISSUE_KEY = /\b[A-Z][A-Z0-9]*-\d+\b/g;
const BARE_WORDS = 4;
const tokensOf = (text: string): string[] =>
  text.toLocaleLowerCase('vi').match(/[\p{L}\p{N}]+/gu) ?? [];
/** The ask's subject as word pairs (a Vietnamese word is two syllables) and long single words. */
const subjectOf = (text: string): string[] => {
  const t = tokensOf(text);
  return [...t.slice(1).map((w, i) => `${t[i]} ${w}`), ...t.filter((w) => w.length >= 5)];
};

/** Whether a line that only follows the ask is about it: it names no other issue, and is a bare answer or shares the ask's words. */
function aboutTheAsk(line: string, ask: string): boolean {
  const own = new Set(ask.match(ISSUE_KEY) ?? []);
  const named = line.match(ISSUE_KEY) ?? [];
  if (named.some((k) => own.has(k))) return true;
  if (named.length > 0) return false;
  if ((line.trim().match(/\S+/g) ?? []).length <= BARE_WORDS) return true;
  const asked = new Set(subjectOf(ask));
  return subjectOf(line).some((w) => asked.has(w));
}

export async function askedReplyOf(
  ask: { rid: string; thread: string; at: Date; messageId: string },
  kept: readonly string[] = [],
): Promise<AskedReplyRead> {
  const person = await askedPersonOf(ask.messageId);
  const named = person.keys.length > 0 || person.labels.length > 0;
  const between = alias(supportActions, 'post_between');
  const placedOn =
    person.nodes.length > 0
      ? sql`EXISTS (SELECT 1 FROM ${conversationPlacements} pl JOIN ${conversationMessages} cm ON cm.id = pl.message_id
                     WHERE cm.external_id = ${supportActions.externalId} AND pl.node_id IN (${sql.join(
                       person.nodes.map((n) => sql`${n}::uuid`),
                       sql`, `,
                     )}))`
      : sql`false`;
  const followsAsk = and(
    eq(supportActions.thread, ask.thread),
    sql`NOT EXISTS (${db
      .select({ one: sql`1` })
      .from(between)
      .where(
        and(
          eq(between.roomId, supportActions.roomId),
          eq(between.thread, ask.thread),
          isNotNull(between.externalId),
          ne(between.externalId, ask.messageId),
          gt(between.createdAt, ask.at),
          sql`${between.createdAt} < ${supportActions.createdAt}`,
          sql`(${between.actorKind} <> 'member' OR ${between.input}->>'bot' = 'true')`,
        ),
      )})`,
  );
  const lines = await db
    .select({
      message: supportActions.externalId,
      by: supportActions.actorLabel,
      thread: supportActions.thread,
      text: sql<string | null>`${supportActions.input}->>'text'`,
      bound: sql<boolean>`(${supportActions.input}->>'replyTo' = ${ask.messageId} OR ${placedOn})`,
      follows: sql<boolean>`${followsAsk}`,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportRooms.rid, ask.rid),
        eq(supportActions.kind, 'message_in'),
        eq(supportActions.actorKind, 'member'),
        sql`${supportActions.input}->>'bot' IS DISTINCT FROM 'true'`,
        isNotNull(supportActions.externalId),
        gt(supportActions.createdAt, ask.at),
        or(
          eq(supportActions.thread, ask.thread),
          sql`${supportActions.input}->>'replyTo' = ${ask.messageId}`,
          placedOn,
        ),
        named
          ? or(
              person.keys.length > 0 ? inArray(supportActions.actorKey, person.keys) : undefined,
              person.labels.length > 0
                ? inArray(supportActions.actorLabel, person.labels)
                : undefined,
            )
          : undefined,
      ),
    )
    .orderBy(asc(supportActions.createdAt));
  const keptSet = new Set(kept);
  const keptAgainst = lines.flatMap((l) =>
    l.message && keptSet.has(l.message) ? [l.message] : [],
  );
  const open = lines.filter((l) => l.message && !keptSet.has(l.message));
  const tied = open.find((l) => l.bound || (l.follows && aboutTheAsk(l.text ?? '', person.text)));
  return {
    reply: tied?.message ? { message: tied.message, by: tied.by } : null,
    replied: open.some((l) => l.thread === ask.thread),
    keptAgainst,
  };
}
