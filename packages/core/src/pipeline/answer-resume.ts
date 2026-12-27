import { TAKEABLE_STATUSES } from '@forge/contracts/issue-machine';
import type { AnswerOutcome, AnswerResume } from '@forge/contracts/questions';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { type IssueStatus, issues, jobs } from '../db/schema.js';
import { agentQuestions, questionWaiters } from '../db/schema-questions.js';
import { sessionInbox } from '../db/schema-session-inbox.js';
import { accountActor, readWorkState, transitionIssueStatus } from '../issues/index.js';
import { lockXact } from '../lib/advisory-lock.js';
import { logger } from '../lib/logger.js';
import { isRefusal, type Refusal } from '../lib/refusal.js';
import { SEND_UNDELIVERED_DEADLINE_MS } from '../lib/session-send-deadline.js';
import { consume } from '../outbox/index.js';
import { AUTONOMOUS_QUESTION_STATUS } from './autonomous-mode.js';
import { isAutonomousProject } from './autonomous-project.js';
import {
  answeredHoldOf,
  answeredResumeOf,
  answerParkFromComment,
  type LoopScope,
  postIssueNoticeOnce,
  recordAnswerResume,
  resolveSessionSend,
} from './ports.js';

/** The issue this answer stopped, while it is still parked for it; null once anything moved it. */
async function parkedIssue(issueId: string) {
  const [issue] = await db
    .select({
      id: issues.id,
      projectId: issues.projectId,
      status: issues.status,
      reopenCount: issues.reopenCount,
    })
    .from(issues)
    .where(eq(issues.id, issueId))
    .limit(1);
  if (!issue || issue.status !== AUTONOMOUS_QUESTION_STATUS) return null;
  return issue;
}

type ParkedIssue = NonNullable<Awaited<ReturnType<typeof parkedIssue>>>;

/**
 * Where an answered park goes: back to the status it left (`issue_work_state.left_status`), never
 * guessed (workflow `issue-lifecycle`). A park that recorded none waits for a person to move it.
 */
async function answeredTarget(issueId: string): Promise<IssueStatus | null> {
  const work = await readWorkState(db, issueId);
  return (work?.leftStatus ?? null) as IssueStatus | null;
}

const ANSWER_REASON_MAX = 2000;

export function answeredReason(
  answer: { questionId: string; body?: string | undefined },
  target: IssueStatus,
): string {
  const said = answer.body?.trim();
  const lead = `answered: question ${answer.questionId} was answered, so the park returns to \`${target}\``;
  return said ? `${lead}. The answer: ${said.slice(0, ANSWER_REASON_MAX)}` : lead;
}

/**
 * Return the park to the status it left, unless a question on the issue is still open once the
 * transition has the row locked. Any refusal is the outcome, named, never a dead delivery: under
 * `key_strict_fifo` a dead one would hold every later answer on this issue (ISS-258).
 */
async function resumeUnasked(
  issue: ParkedIssue,
  target: IssueStatus | null,
  answer: { questionId: string; answeredBy: string; body?: string },
): Promise<AnswerOutcome> {
  if (target === null) return { kind: 'no_left_status' };
  try {
    // the move names the answer that made it, on its `kernel_transitions` row and outbox event
    await transitionIssueStatus(issue, target, await accountActor(answer.answeredBy), {
      requireNoOpenQuestions: true,
      reason: answeredReason(answer, target),
      transitionReason: answeredReason(answer, target),
    });
    return { kind: 'resumed', to: target };
  } catch (err) {
    if (!isRefusal(err)) throw err;
    const lead = err.refusals[0] as (Refusal & { openQuestionIds?: unknown }) | undefined;
    if (err.refusals.some((r) => r.code === 'OPEN_QUESTIONS')) {
      const ids = Array.isArray(lead?.openQuestionIds) ? lead.openQuestionIds.map(String) : [];
      return { kind: 'other_question', questionIds: ids };
    }
    return {
      kind: 'refused',
      code: lead?.code ?? err.fallbackCode,
      detail: lead?.detail ?? err.message,
    };
  }
}

/**
 * Whether a box registered itself to read THIS answer back.
 */
async function aBoxWillReadThisAnswer(questionId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: questionWaiters.id })
    .from(questionWaiters)
    .where(eq(questionWaiters.questionId, questionId))
    .limit(1);
  return row !== undefined;
}

/**
 * What one answer does to the park it stopped. An answer that says the issue still waits holds it
 * where it is, unless it named a blocker whose `blocks` edge withholds the status the park returns
 * to (ISS-257); otherwise a box that registered to read it back does, or the park returns where it
 * left. A job's session never waits in its process for one (`jobs/events-routes.ts:assertNoJobPark`).
 */
async function answerThePark(
  issue: ParkedIssue,
  p: { questionId: string; body: string; answeredBy: string },
): Promise<AnswerOutcome> {
  if (!(await isAutonomousProject(issue.projectId))) return { kind: 'staged' };
  const target = await answeredTarget(issue.id);
  const hold = await answeredHoldOf(p.questionId);
  if (hold) {
    const edgeHolds =
      hold.blockedBy !== undefined && target !== null && TAKEABLE_STATUSES.includes(target);
    return edgeHolds ? resumeUnasked(issue, target, p) : { kind: 'held' };
  }
  if (await aBoxWillReadThisAnswer(p.questionId)) return { kind: 'box_reads' };
  return resumeUnasked(issue, target, p);
}

/**
 * Resume the park an answer stopped, once, recording what it did. The answer's own request and the
 * outbox both call it: the request so its response names the outcome (ISS-2153), the outbox so a
 * crash between the two loses nothing. The lock makes the second read the first's record.
 */
export async function resumeAnswered(p: {
  issueId: string;
  questionId: string;
  body: string;
  answeredBy: string;
}): Promise<AnswerResume | null> {
  return db.transaction(async (tx) => {
    await lockXact(tx, 'answerResume', p.questionId);
    const recorded = await answeredResumeOf(p.questionId);
    if (recorded) return recorded;
    const issue = await parkedIssue(p.issueId);
    if (!issue) return null;
    const outcome = await answerThePark(issue, p);
    const resume = { ...outcome, at: new Date().toISOString() };
    await recordAnswerResume(p.questionId, resume);
    logger.info(
      { issueId: p.issueId, questionId: p.questionId, outcome: outcome.kind },
      'answer-resume: recorded what the answer did to its park',
    );
    return resume;
  });
}

/**
 * Register the answer-resume subscriber. Called once at boot from `src/index.ts`. A staged
 * project's answer moves nothing, and that too is recorded on the answer.
 */
export function registerAnswerResume(): void {
  consume('comment.created', {
    name: 'park-answer',
    handle: async (p) => {
      await answerParkFromComment({
        projectId: p.projectId,
        issueId: p.issueId,
        commentId: p.commentId,
        authored: p.authored,
      });
    },
  });
  consume('question.answered', {
    name: 'answer-resume',
    handle: async (p) => {
      if (!p.issueId) return;
      const issueId = p.issueId;
      try {
        await resumeAnswered({ ...p, issueId });
      } catch (err) {
        logger.error({ err, issueId }, 'answer-resume: resuming on an answer failed');
        throw err;
      }
    },
  });
}

/**
 * An answer a live session never confirmed past the declared deadline is not waited on any
 * longer: the issue says so, by name, once, and the park moves on like a gone session's.
 */
async function sayAnswerUndelivered(
  inbox: typeof sessionInbox.$inferSelect,
  issueId: string,
  authorId: string,
): Promise<void> {
  const minutes = Math.round(SEND_UNDELIVERED_DEADLINE_MS / 60_000);
  logger.warn(
    { issueId, agentSessionId: inbox.agentSessionId, seq: inbox.seq },
    'answer-resume: the answer was never confirmed by the session that asked, past the deadline',
  );
  const marker = `answer-undelivered:${inbox.agentSessionId}:${inbox.seq}`;
  const body =
    `Your answer was not confirmed by the session that asked within ${minutes} minutes ` +
    '(the pane refused it or the box said nothing), so the issue moves on without that session: ' +
    'the answer is acted on by a new run instead. (' +
    marker +
    ')';
  await postIssueNoticeOnce({
    issueId,
    authorId,
    body,
    marker,
  });
}

/**
 * Hop 3d — the answer that never reached anyone.
 *
 * An answer handed to a live session (`questions/answer-record.ts`, `release-batch/approval-wake.ts`)
 * returns before anyone knows whether it arrived, and RFC 0003 forbids guessing. This is where
 * that episode is decided: `gone` means no live session consumed it, so the
 * answer becomes a dispatch after all — the print behaviour, arrived at late
 * rather than assumed early.
 */
export async function resumeLapsedAnswers(
  now: Date = new Date(),
  scope: LoopScope = {},
): Promise<number> {
  const rows = await db
    .select({
      inbox: sessionInbox,
      issueId: jobs.issueId,
      authorId: sql<string>`${agentQuestions.steps} -> -1 ->> 'answeredBy'`,
    })
    .from(sessionInbox)
    .innerJoin(jobs, eq(jobs.agentSessionId, sessionInbox.agentSessionId))
    .innerJoin(issues, eq(issues.id, jobs.issueId))
    .innerJoin(agentQuestions, sql`${agentQuestions.id}::text = ${sessionInbox.intentId}`)
    .where(
      and(
        eq(sessionInbox.kind, 'answer'),
        isNull(sessionInbox.appliedAt),
        eq(issues.status, AUTONOMOUS_QUESTION_STATUS),
        scope.projectId ? eq(issues.projectId, scope.projectId) : sql`true`,
      ),
    );

  let resumed = 0;
  for (const { inbox, issueId, authorId } of rows) {
    const { outcome } = await resolveSessionSend(inbox, now.getTime());
    if ((outcome !== 'gone' && outcome !== 'undelivered') || !issueId || !authorId) continue;
    if (outcome === 'undelivered') await sayAnswerUndelivered(inbox, issueId, authorId);
    const issue = await parkedIssue(issueId);
    if (!issue || !(await isAutonomousProject(issue.projectId))) continue;
    const resume = await resumeUnasked(issue, await answeredTarget(issue.id), {
      questionId: inbox.intentId,
      answeredBy: authorId,
    });
    await recordAnswerResume(inbox.intentId, { ...resume, at: now.toISOString() });
    if (resume.kind !== 'resumed') continue;
    resumed += 1;
    logger.info(
      { issueId, agentSessionId: inbox.agentSessionId, seq: inbox.seq },
      'answer-resume: the session that asked is gone, so the park moved on',
    );
  }
  return resumed;
}
