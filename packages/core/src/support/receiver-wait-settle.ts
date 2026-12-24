// A wait on recorded work settles when the work's outcome is recorded (ISS-2111 criterion 13): the issue moved to a
// landing mark or an end, a verdict was recorded, or an answer was given on the issue. Core settles it by its own record,
// in the act's own delivery, so a person is not left owed an answer on work already recorded. Nothing is refused and no
// agent is made to close it: the receiver's turn lists live waits only, and this is what makes a wait stop being live.

import { ISSUE_DISPATCH_TERMINAL_STATUSES } from '@forge/contracts/issue-machine';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { comments } from '../db/schema-comments.js';
import { conversationNodes } from '../db/schema-conversation-tree.js';
import { issues } from '../db/schema-issues.js';
import { logger } from '../lib/logger.js';
import { consume } from '../outbox/index.js';

/** A wait is live while it is open or waiting; a decided, closed or dropped one is left as it stands. */
const LIVE = ['open', 'waiting'] as const;
const ENDED_STATUSES: ReadonlySet<string> = new Set(ISSUE_DISPATCH_TERMINAL_STATUSES);

/** What the record now says of the work a wait names, and when it said it. */
export type RecordedOutcome =
  | { kind: 'status'; status: string; mergedAt: Date | null; at: Date }
  | { kind: 'verdict'; at: Date }
  | { kind: 'answer'; at: Date };

/**
 * Whether an outcome settles a wait born at `born`: only an outcome recorded after the wait began counts, so a wait
 * opened on work already closed is the agent's to read, never settled by an older record. A status settles on a landing
 * mark or an end (awaiting_release, closed, dropped); a verdict and an answer settle by being recorded.
 */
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

/**
 * Close every live wait of the project that names the issue and that `outcome` settles. Returns the ids it closed.
 * The wait names the issue in its statement or its exact-identifier fields; a wait naming no issue is never touched.
 */
export async function settleWaitsNaming(
  projectId: string,
  issueId: string,
  outcome: (issue: { mergedAt: Date | null }) => RecordedOutcome | null,
): Promise<string[]> {
  const [issue] = await db
    .select({
      issSeq: issues.issSeq,
      mergedAt: issues.mergedAt,
    })
    .from(issues)
    .where(and(eq(issues.id, issueId), eq(issues.projectId, projectId)))
    .limit(1);
  if (!issue) return [];
  const recorded = outcome(issue);
  if (!recorded) return [];
  const pattern = keyPatternOf(issue.issSeq);
  const waits = await db
    .select({ id: conversationNodes.id, createdAt: conversationNodes.createdAt })
    .from(conversationNodes)
    .where(
      and(
        eq(conversationNodes.projectId, projectId),
        eq(conversationNodes.kind, 'wait'),
        inArray(conversationNodes.state, [...LIVE]),
        sql`(${conversationNodes.statement} ~* ${pattern} OR ${conversationNodes.fields}::text ~* ${pattern})`,
      ),
    );
  const settled = waits.filter((w) => settlesWait(w.createdAt, recorded)).map((w) => w.id);
  if (settled.length === 0) return [];
  const now = new Date();
  await db
    .update(conversationNodes)
    .set({ state: 'closed', closedAt: now, lastTouchedAt: now })
    .where(
      and(inArray(conversationNodes.id, settled), inArray(conversationNodes.state, [...LIVE])),
    );
  return settled;
}

/** Whether a comment is an answer on the issue: a pinned decision, or a reply to a question comment. */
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

async function guarded(of: string, run: () => Promise<string[]>): Promise<void> {
  try {
    const closed = await run();
    if (closed.length > 0)
      logger.info({ of, closed }, 'receiver-wait-settle: waits settled by the record');
  } catch (err) {
    // a failed settle leaves the wait live, which is the safe side; the delivery retries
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
        if (!said?.answers) return [];
        return settleWaitsNaming(p.projectId, p.issueId, () => ({ kind: 'answer', at: said.at }));
      }),
  });
}
