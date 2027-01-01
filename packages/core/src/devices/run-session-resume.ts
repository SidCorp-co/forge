/**
 * A box run whose core session failed while the run stays live on its box is resumed by its master
 * (ISS-2396 c24, FB-1854): core opens a session for the same box run again, the issue's lease returns
 * to it, and each issue the failed session's end handed back goes to `in_progress` again. A builder
 * run's session failed while its master stood at a dialog; core moved the issue back to `open` with no
 * holder, the box refused a new declare over the held tree, and the master wrote the lease by hand.
 * The tree and its uncommitted work are the box's and stay where they are.
 */

import { RUN_ISSUES_METADATA_KEY, RUN_SESSION_KIND } from '@forge/contracts/agent-sessions';
import type { IssueStatus } from '@forge/contracts/issue-machine';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { agentSessions, issues, pipelineRuns, terminalAgentSessionStatuses } from '../db/schema.js';
import { transitionIssueStatus } from '../issues/index.js';
import { seqOfCanonicalIssueKey } from '../lib/issue-ref.js';
import { isRefusal } from '../lib/refusal.js';
import { BOX_RUN_ID_METADATA_KEY, openRunSession } from './run-session.js';
import { refuseDevice } from './refusals.js';

/** Where a run's claim takes an issue from: the statuses `run.claimed` leaves for `in_progress`. */
const CLAIMED_FROM: readonly IssueStatus[] = ['open', 'reopen', 'approved'];

type OpenArgs = Parameters<typeof openRunSession>[0];

export interface ResumedRunSession {
  sessionId: string;
  runId: string;
  /** The issues moved back to `in_progress` under the new session. */
  resumed: string[];
}

/** The failed session named, as one of this box's sessions for this box run; refused by name otherwise. */
async function failedSessionOf(args: {
  deviceId: string;
  boxRunId: string;
  failedSessionId: string;
}): Promise<void> {
  const [row] = await db
    .select({ status: agentSessions.status })
    .from(agentSessions)
    .innerJoin(pipelineRuns, eq(pipelineRuns.id, agentSessions.pipelineRunId))
    .where(
      and(
        eq(agentSessions.id, args.failedSessionId),
        eq(agentSessions.deviceId, args.deviceId),
        eq(agentSessions.kind, RUN_SESSION_KIND),
        sql`${pipelineRuns.metadata}->>${BOX_RUN_ID_METADATA_KEY} = ${args.boxRunId}`,
      ),
    );
  if (!row) {
    throw refuseDevice(
      'RUN_RESUME_SESSION_UNKNOWN',
      `run session ${args.failedSessionId} is none of this box's sessions for run ${args.boxRunId}: a resume names the session the run's row on the box carries`,
      '/failedSessionId',
    );
  }
  if (!(terminalAgentSessionStatuses as readonly string[]).includes(row.status)) {
    throw refuseDevice(
      'RUN_RESUME_SESSION_LIVE',
      `run session ${args.failedSessionId} of run ${args.boxRunId} is still ${row.status} at core, so it holds its issues and there is nothing to resume`,
      '/failedSessionId',
    );
  }
}

/** Move each issue the resumed session holds back to `in_progress` from where its failed session's end left it. */
async function reclaim(
  projectId: string,
  keys: readonly string[],
  actor: { id: string; ownerId: string },
  reason: string,
): Promise<string[]> {
  const seqs = keys.map(seqOfCanonicalIssueKey);
  if (seqs.length === 0) return [];
  const rows = await db
    .select({
      id: issues.id,
      issSeq: issues.issSeq,
      status: issues.status,
      reopenCount: issues.reopenCount,
    })
    .from(issues)
    .where(and(eq(issues.projectId, projectId), inArray(issues.issSeq, seqs)));
  const moved: string[] = [];
  for (const issue of rows) {
    if (!CLAIMED_FROM.includes(issue.status as IssueStatus)) continue;
    try {
      await transitionIssueStatus(
        { id: issue.id, projectId, status: issue.status as IssueStatus, reopenCount: issue.reopenCount },
        'in_progress',
        { type: 'device', ...actor },
        { transitionReason: reason, reason },
      );
      moved.push(`ISS-${issue.issSeq}`);
    } catch (err) {
      if (isRefusal(err, 'NO_OP')) continue;
      throw err;
    }
  }
  return moved;
}

/**
 * Resume box run `boxRunId` whose core session `failedSessionId` failed: open it a session again (the
 * open takes the leases), then put its issues back at `in_progress`.
 */
export async function resumeRunSession(
  args: OpenArgs & { boxRunId: string; failedSessionId: string; ownerId: string },
): Promise<ResumedRunSession> {
  await failedSessionOf(args);
  const { failedSessionId, ownerId, ...open } = args;
  const opened = await openRunSession(open);
  const [run] = await db
    .select({ keys: sql<string[]>`COALESCE(${pipelineRuns.metadata} -> ${RUN_ISSUES_METADATA_KEY}, '[]'::jsonb)` })
    .from(pipelineRuns)
    .where(eq(pipelineRuns.id, opened.runId));
  const reason = `run ${args.boxRunId} resumed by its master: its core session ${failedSessionId} had failed while the run stayed live on its box, and session ${opened.sessionId} holds it again`;
  const resumed = await reclaim(args.projectId, run?.keys ?? [], { id: args.deviceId, ownerId }, reason);
  return { ...opened, resumed };
}
