// A holder is the call's run, an open run or session of the project, or its writer's seat (ISS-2410).

import type { IssueUpdateRefusalCode } from '@forge/contracts/issues';
import { sql } from 'drizzle-orm';
import { currentPatScope, type NamedRun } from '../credentials/pat-scope.js';
import type { Tx } from '../db/client.js';
import { refuser } from '../lib/refusal.js';
import { terminalSessionList } from './issue-lease.js';
import { runSessionHoldersOf } from './run-holder.js';
import { holderIsSeatName, leaseHolderOf } from './session-claim.js';

const refuse = refuser<IssueUpdateRefusalCode>('ISSUE_UPDATE_REFUSED');

const namesRun = (holder: string, run: NamedRun | null) =>
  run !== null && [run.asked, run.sessionId, run.runId, run.boxRunId].includes(holder);

async function sessionNamed(
  executor: Pick<Tx, 'execute'>,
  projectId: string,
  holder: string,
): Promise<{ status: string; ended: boolean } | null> {
  const [row] = (await executor.execute(sql`
    SELECT s.status, s.status IN (${terminalSessionList}) AS ended
      FROM agent_sessions s
      LEFT JOIN pipeline_runs r ON r.id = s.pipeline_run_id
     WHERE s.project_id = ${projectId}
       AND (s.id::text = ${holder} OR r.id::text = ${holder} OR r.metadata->>'boxRunId' = ${holder})
     ORDER BY s.created_at DESC
     LIMIT 1
  `)) as unknown as Array<{ status: string; ended: boolean }>;
  return row ?? null;
}

export async function refuseNewLeaseHolder(
  executor: Pick<Tx, 'execute'>,
  issue: { id: string; projectId: string },
  lease: { present: boolean; value: unknown },
  prior: unknown = null,
): Promise<void> {
  const holder = lease.present ? leaseHolderOf(lease.value) : null;
  if (holder === null || holder === leaseHolderOf(prior)) return;
  const run = currentPatScope()?.run ?? null;
  await refuseUnknownLeaseHolder(executor, {
    projectId: issue.projectId,
    issueId: issue.id,
    holder,
    run,
  });
}

async function refuseUnknownLeaseHolder(
  executor: Pick<Tx, 'execute'>,
  args: { projectId: string; issueId: string; holder: string; run: NamedRun | null },
): Promise<void> {
  const { holder, run } = args;
  if (namesRun(holder, run)) return;
  const named = await sessionNamed(executor, args.projectId, holder);
  if (named && !named.ended && named.status !== 'queued') return;
  if (!named && holderIsSeatName(holder)) return;
  const over = await runSessionHoldersOf(executor, args.issueId);
  const valid = [
    ...(run ? [`the run this call names (${run.asked})`] : []),
    ...(over.length > 0 ? [`a run declared over it (${over.map((h) => h.runId).join(', ')})`] : []),
    'any declared run or open session of this project, by its session, run or box run id',
    "your own seat's name, one word of at most 100 letters, digits and `_ . : @ + -`",
  ];
  const why = named
    ? `names a run of this project that is ${named.ended ? `ended (\`${named.status}\`)` : 'queued, not admitted'}`
    : 'names no declared open run, no open session and no seat';
  throw refuse(
    'LEASE_HOLDER_UNKNOWN',
    `the lease's holder \`${holder.slice(0, 200)}\` ${why}, so the lease would be held by nobody. Take it under ${valid.join('; or ')}.`,
    '/sessionContext/lease/holder',
  );
}
