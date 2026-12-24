import { ISSUE_DISPATCH_TERMINAL_STATUSES } from '@forge/contracts/issue-machine';
import { and, eq } from 'drizzle-orm';
import { closeLiveWaitsMatching, type WaitSettleResult } from '../conversations/index.js';
import { db } from '../db/client.js';
import { comments } from '../db/schema-comments.js';
import { issues } from '../db/schema-issues.js';
import { logger } from '../lib/logger.js';
import { consume } from '../outbox/index.js';

const ENDED_STATUSES: ReadonlySet<string> = new Set(ISSUE_DISPATCH_TERMINAL_STATUSES);

/** What the record now says of the work a wait names, and when it said it. */
export type RecordedOutcome =
  | { kind: 'status'; status: string; mergedAt: Date | null; at: Date }
  | { kind: 'verdict'; at: Date }
  | { kind: 'answer'; at: Date };

export function settlesWait(born: Date, outcome: RecordedOutcome): boolean {
  if (outcome.kind === 'status') {
    const landed = outcome.mergedAt !== null && outcome.mergedAt.getTime() > born.getTime();
    const ended = ENDED_STATUSES.has(outcome.status) && outcome.at.getTime() > born.getTime();
    return landed || ended;
  }
  return outcome.at.getTime() > born.getTime();
}

/** The issue key a wait names, as the pattern the statement and fields are read for. */
export function keyPatternOf(issSeq: number): string {
  return `\\mISS-${issSeq}\\M`;
}

export async function settleWaitsNaming(
  projectId: string,
  issueId: string,
  outcome: (issue: { mergedAt: Date | null }) => RecordedOutcome | null,
): Promise<WaitSettleResult> {
  const [issue] = await db
    .select({
      issSeq: issues.issSeq,
      mergedAt: issues.mergedAt,
    })
    .from(issues)
    .where(and(eq(issues.id, issueId), eq(issues.projectId, projectId)))
    .limit(1);
  const none: WaitSettleResult = { closed: [], keptForFollowUp: [] };
  if (!issue) return none;
  const recorded = outcome(issue);
  if (!recorded) return none;
  const pattern = keyPatternOf(issue.issSeq);
  return closeLiveWaitsMatching(projectId, pattern, (born) => settlesWait(born, recorded));
}

async function commentAnswers(commentId: string): Promise<{ answers: boolean; at: Date } | null> {
  const [c] = await db
    .select({ intent: comments.intent, parentId: comments.parentId, at: comments.createdAt })
    .from(comments)
    .where(eq(comments.id, commentId))
    .limit(1);
  if (!c) return null;
  if (c.intent === 'decision') return { answers: true, at: c.at };
  if (!c.parentId) return { answers: false, at: c.at };
  const [parent] = await db
    .select({ intent: comments.intent })
    .from(comments)
    .where(eq(comments.id, c.parentId))
    .limit(1);
  return { answers: parent?.intent === 'question', at: c.at };
}

async function guarded(of: string, run: () => Promise<WaitSettleResult>): Promise<void> {
  try {
    const { closed, keptForFollowUp } = await run();
    if (closed.length > 0)
      logger.info({ of, closed }, 'receiver-wait-settle: waits settled by the record');
    if (keptForFollowUp.length > 0)
      logger.warn(
        { of, kept: keptForFollowUp },
        'receiver-wait-settle: the record answered these waits but a follow-up is attached to each and nobody answered it, so they stay open',
      );
  } catch (err) {
    logger.error({ err, of }, 'receiver-wait-settle: settling failed');
    throw err;
  }
}

export function registerWaitSettle(): void {
  const name = 'support-wait-settle';
  consume('issue.transitioned', {
    name,
    handle: (p) =>
      guarded('issue.transitioned', () =>
        settleWaitsNaming(p.projectId, p.issueId ?? p.id, (i) => ({
          kind: 'status',
          status: p.to,
          mergedAt: i.mergedAt,
          at: new Date(p.at),
        })),
      ),
  });
  consume('verdict.recorded', {
    name,
    handle: (p) =>
      guarded('verdict.recorded', () =>
        settleWaitsNaming(p.projectId, p.issueId, () => ({ kind: 'verdict', at: new Date() })),
      ),
  });
  consume('comment.created', {
    name,
    handle: (p) =>
      guarded('comment.created', async () => {
        const said = await commentAnswers(p.commentId);
        if (!said?.answers) return { closed: [], keptForFollowUp: [] };
        return settleWaitsNaming(p.projectId, p.issueId, () => ({ kind: 'answer', at: said.at }));
      }),
  });
}
