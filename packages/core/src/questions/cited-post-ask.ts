// ISS-2282 c53 (FB-1762): a question whose own record (its rounds, or a decision on its issue) cites a chat
// message Forge holds as a master's post, of any project, in any room or thread, was asked at that post.

import { and, desc, eq, gt, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { agentQuestions } from '../db/schema-questions.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { reasonedDecisionsOn } from '../issues/index.js';
import { citedChatIds } from '../lib/chat-ids.js';
import type { QuestionAsked } from './open-facts.js';

// support's tool name (`thread-answer.ts`), read here as written: support imports this module
const MASTER_POST = 'master_post';

export async function citedPostAsksOf(
  questionIds: readonly string[],
): Promise<Map<string, QuestionAsked>> {
  const out = new Map<string, QuestionAsked>();
  if (questionIds.length === 0) return out;
  const qs = await db
    .select({ id: agentQuestions.id, issueId: agentQuestions.issueId, steps: agentQuestions.steps })
    .from(agentQuestions)
    .where(inArray(agentQuestions.id, [...questionIds]));
  const decisions = await reasonedDecisionsOn([
    ...new Set(qs.flatMap((q) => (q.issueId ? [q.issueId] : []))),
  ]);
  const cited = new Map(
    qs.map((q) => {
      const words = (q.steps ?? []).flatMap((s) => [s.prompt ?? '', s.plain ?? '']);
      for (const d of decisions)
        if (d.issueId === q.issueId) words.push(d.decision ?? '', d.why, d.condition ?? '');
      return [q.id, new Set(citedChatIds(words.join('\n')))] as const;
    }),
  );
  const all = [...new Set([...cited.values()].flatMap((s) => [...s]))];
  if (all.length === 0) return out;
  const posts = await db
    .select({
      at: supportActions.createdAt,
      messageId: supportActions.externalId,
      rid: supportRooms.rid,
      thread: supportActions.thread,
    })
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(and(eq(supportActions.tool, MASTER_POST), inArray(supportActions.externalId, all)))
    .orderBy(supportActions.createdAt);
  for (const [id, ids] of cited) {
    const p = posts.find((x) => x.messageId && ids.has(x.messageId));
    if (!p?.messageId) continue;
    const thread = p.thread ?? p.messageId;
    const [reply] = await db
      .select({ id: supportActions.id })
      .from(supportActions)
      .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
      .where(
        and(
          eq(supportRooms.rid, p.rid),
          eq(supportActions.thread, thread),
          eq(supportActions.kind, 'message_in'),
          eq(supportActions.actorKind, 'member'),
          gt(supportActions.createdAt, p.at),
        ),
      )
      .orderBy(desc(supportActions.createdAt))
      .limit(1);
    out.set(id, {
      at: p.at.toISOString(),
      rid: p.rid,
      thread,
      messageId: p.messageId,
      replied: Boolean(reply),
    });
  }
  return out;
}
