// The comment that answers a park (REQ-130 BC-3): who wrote it, or whose ruling it records, decides; never what it says.

import { and, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { comments, issues, users } from '../db/schema.js';
import { agentQuestions } from '../db/schema-questions.js';
import { parkSince, personNamedBy, projectMembersOf, projectOwnerOf } from '../issues/index.js';
import { answeredHoldOf, recordAnswerResume } from './answer-outcome.js';
import { answerWaitingQuestions } from './answer-record.js';
import { openParkWaitsOn } from './issue-coupling.js';

type Question = typeof agentQuestions.$inferSelect;

const NAMES_THE_OWNER = /(?<![\p{L}])(?:owner|chủ dự án)(?![\p{L}])/iu; // i18n-allow: a ruling names its owner in Vietnamese too

/** Whether a comment is the owed answer: the asked person's own words, or an agent's decision citing their authority. */
function answersFor(
  c: { authorId: string; authored: 'human' | 'agent'; authority: string | null },
  asked: string | null,
  people: { owner: { userId: string; name: string } | null; names: (id: string) => string[] },
): boolean {
  const who = asked ?? people.owner?.userId ?? null;
  if (who === null) return false;
  if (c.authored === 'human') return c.authorId === who;
  if (!c.authority) return false;
  if (who === people.owner?.userId && NAMES_THE_OWNER.test(c.authority)) return true;
  return personNamedBy(c.authority, people.names(who)) !== null;
}

/**
 * Answer the open free-text park question a comment answers, so the park returns by the answer's own
 * door. Returns the answered question ids, or none where the comment is nobody's owed answer.
 */
export async function answerParkFromComment(p: {
  projectId: string;
  issueId: string;
  commentId: string;
  authored: 'human' | 'agent';
}): Promise<string[]> {
  return db.transaction(async (tx) => {
    const [issue] = await tx
      .select({ status: issues.status })
      .from(issues)
      .where(eq(issues.id, p.issueId))
      .limit(1)
      .for('update');
    if (issue?.status !== 'needs_info') return [];
    const [said] = await tx
      .select({
        authorId: comments.authorId,
        intent: comments.intent,
        decision: comments.decision,
        body: comments.body,
        at: comments.createdAt,
      })
      .from(comments)
      .innerJoin(users, eq(users.id, comments.authorId))
      .where(eq(comments.id, p.commentId))
      .limit(1);
    const since = await parkSince(tx, p.issueId);
    if (!said || !since || said.at <= since || said.intent === 'question') return [];
    const waits = (await openParkWaitsOn(tx, p.issueId)).filter(
      (w) => w.awaitsDesign === null && w.awaitsMerge === null,
    );
    if (waits.length === 0) return [];
    const open = (
      await tx
        .select()
        .from(agentQuestions)
        .where(and(eq(agentQuestions.issueId, p.issueId), eq(agentQuestions.status, 'open')))
        .for('update')
    ).filter(
      (q: Question) =>
        q.blockerKind === 'human' && waits.some((w) => w.questionId === q.id) && q.batchId === null,
    );
    const members = await projectMembersOf(p.projectId, tx);
    const owner = await projectOwnerOf(p.projectId, tx);
    const named = [...members, ...(owner ? [owner] : [])];
    const c = {
      authorId: said.authorId,
      authored: p.authored,
      authority: said.intent === 'decision' ? (said.decision?.authority ?? null) : null,
    };
    const mine = open.filter((q) =>
      answersFor(c, q.askedOfUserId, {
        owner,
        names: (id) => named.filter((m) => m.userId === id).map((m) => m.name),
      }),
    );
    if (mine.length === 0) return [];
    const body =
      p.authored === 'agent' && said.decision
        ? `${said.decision.decision} (decided by ${said.decision.authority})`
        : said.body;
    return answerWaitingQuestions(tx, mine, {
      body: body.slice(0, 8_000),
      by: said.authorId,
      agency: p.authored,
      source: 'comments',
      waitsOn: 'the words of whoever owes it',
    });
  });
}

export const parkAnswerPorts = { answeredHoldOf, answerParkFromComment, recordAnswerResume };
