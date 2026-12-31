// A decision put to a person in the project's decision thread in place of a direct message (ISS-2112
// c5): each post is recorded with the waits it asks, and a person's reply in that thread is recorded
// against the one it quotes, else against the thread's latest post where that post asks exactly one.
// A reply that settles nothing it can name is left to the room.

import { and, asc, eq } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { resolveSpeaker } from '../assistant/index.js';
import { sayInCase } from '../cases/index.js';
import { outsideTokenScope } from '../credentials/pat-scope.js';
import { db } from '../db/client.js';
import { cases } from '../db/schema-cases.js';
import { agentQuestions } from '../db/schema-questions.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import type { RocketChatIncomingMessage } from '../integrations/rocketchat/index.js';
import { citedChatIds } from '../lib/chat-ids.js';
import { logger } from '../lib/logger.js';
import { answerAs } from '../questions/index.js';
import { givenOf, takeDeciderReply } from './decider-reply.js';
import type { RoomRow } from './store.js';
import { roomAuth } from './thread.js';
import { VENUE_ASK, type VenueItem } from './venue-ask-record.js';

/** The one item `m` answers: the quoted post's, else the thread's latest post's, where it asks one. */
function itemOf(
  posts: readonly { messageId: string | null; items: VenueItem[] }[],
  text: string,
): VenueItem | null {
  const cited = new Set(citedChatIds(text));
  const quoted = posts.filter((p) => p.messageId && cited.has(p.messageId));
  const post = quoted.length > 0 ? (quoted.length === 1 ? quoted[0] : undefined) : posts.at(-1);
  return post?.items.length === 1 ? (post.items[0] ?? null) : null;
}

/** The words of a reply, its quote links taken out. */
const wordsOf = (text: string) => text.replace(/\[\s*\]\([^)]*\)/g, '').trim();

export async function takeVenueReply(m: RocketChatIncomingMessage): Promise<boolean> {
  if (m.isSystem || !m.tmid) return false;
  const rows = await db
    .select({
      input: supportActions.input,
      messageId: supportActions.externalId,
      room: supportRooms,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportRooms.rid, m.rid),
        eq(supportActions.thread, m.tmid),
        eq(supportActions.kind, 'routed'),
        eq(supportActions.tool, VENUE_ASK),
      ),
    )
    .orderBy(asc(supportActions.createdAt));
  const first = rows[0];
  if (!first) return false;
  const posts = rows.map((r) => ({
    messageId: r.messageId,
    items: (r.input as { items: VenueItem[] }).items,
  }));
  const item = itemOf(posts, m.text);
  const words = wordsOf(m.text);
  if (!item || item.kind === 'other' || !words) return false;
  const room = first.room as RoomRow;
  const { namespace } = await roomAuth(room);
  const who = await resolveSpeaker(
    { source: 'rocketchat', namespace, externalId: m.userId },
    room.projectId,
  );
  if (!who.linked) return false;
  return item.kind === 'question'
    ? answerQuestion(item.id, words, who.userId)
    : sayAsOwner(item.id, words, who.userId);
}

async function answerQuestion(questionId: string, words: string, userId: string): Promise<boolean> {
  const [q] = await db
    .select({
      id: agentQuestions.id,
      projectId: agentQuestions.projectId,
      status: agentQuestions.status,
      steps: agentQuestions.steps,
    })
    .from(agentQuestions)
    .where(eq(agentQuestions.id, questionId))
    .limit(1);
  if (q?.status !== 'open') return false;
  const taken = givenOf({ ...q, askedOf: userId }, words);
  if (!taken) return false;
  try {
    await answerAs({
      questionId,
      answer: taken.given,
      round: taken.round,
      userId,
      via: 'assistant',
    });
    return true;
  } catch (err) {
    if (!(err instanceof HTTPException)) throw err;
    logger.warn(
      { questionId, reason: err.message },
      'support: a venue reply was not taken as the answer',
    );
    return false;
  }
}

async function sayAsOwner(caseId: string, words: string, userId: string): Promise<boolean> {
  const [row] = await db
    .select({ waitingOn: cases.waitingOnRole })
    .from(cases)
    .where(eq(cases.id, caseId))
    .limit(1);
  if (row?.waitingOn !== 'owner') return false;
  const said = await outsideTokenScope(() =>
    sayInCase({ userId, agency: 'human' }, caseId, { as: 'owner', body: words.slice(0, 8_000) }),
  );
  if (!said.ok) {
    logger.warn({ caseId, refusals: said.refusals }, 'support: a venue reply reached no case');
  }
  return said.ok;
}

/** A reply in a thread, taken by the product question put there, else by a post of the decision thread. */
export const takeThreadReply = async (m: RocketChatIncomingMessage): Promise<boolean> =>
  (await takeDeciderReply(m)) || takeVenueReply(m);
