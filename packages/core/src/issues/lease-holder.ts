// A holder is the call's run, an open run or session of the project, or the writer's own seat (ISS-2410):
// a box's `forge-master-<its name>` or a run id its tree holds, else its account's (`writerSeats`).

import type { IssueUpdateRefusalCode } from '@forge/contracts/issues';
import { sql } from 'drizzle-orm';
import { currentPatScope, type NamedRun } from '../credentials/pat-scope.js';
import type { Tx } from '../db/client.js';
import { refuser } from '../lib/refusal.js';
import { type CallerBox, leaseSeatOf } from './caller-box.js';
import { terminalSessionList } from './issue-lease.js';
import { runSessionHoldersOf } from './run-holder.js';
import { holderIsSeatName, leaseHolderOf } from './session-claim.js';

const refuse = refuser<IssueUpdateRefusalCode>('ISSUE_UPDATE_REFUSED');

const namesRun = (holder: string, run: NamedRun | null) =>
  run !== null && [run.asked, run.sessionId, run.runId, run.boxRunId].includes(holder);

export function boxSeats(boxName: string): string[] {
  const name = boxName.toLowerCase().replace(/[^\w.:@+-]+/gu, '-');
  const stem = name.replace(/-[^-]+$/u, '');
  return [...new Set([stem, name])].filter((s) => s.length > 0).map((s) => `forge-master-${s}`);
}

const PLUGIN_RUN_ID_IN_TREE = /^iss-\d+(\+\d+)*-[0-9a-f]{8}$/u;

async function boxSeatsOf(executor: Pick<Tx, 'execute'>, deviceId: string): Promise<string[]> {
  const [row] = (await executor.execute(
    sql`SELECT name FROM devices WHERE id = ${deviceId}`,
  )) as unknown as Array<{ name: string }>;
  return row ? boxSeats(row.name) : [];
}

export async function writerSeats(
  executor: Pick<Tx, 'execute'>,
  writer: CallerBox | null,
  run: NamedRun | null,
): Promise<{ box: boolean; seats: string[] }> {
  const deviceId = writer?.deviceId ?? null;
  if (deviceId) return { box: true, seats: await boxSeatsOf(executor, deviceId) };
  const userId = writer?.userId ?? null;
  return { box: false, seats: userId && !run ? [leaseSeatOf(userId)] : [] };
}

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
  prior: unknown,
  writer: CallerBox | null,
): Promise<void> {
  const holder = lease.present ? leaseHolderOf(lease.value) : null;
  if (holder === null || holder === leaseHolderOf(prior)) return;
  const run = currentPatScope()?.run ?? null;
  await refuseUnknownLeaseHolder(executor, {
    projectId: issue.projectId,
    issueId: issue.id,
    holder,
    run,
    writer,
  });
}

async function refuseUnknownLeaseHolder(
  executor: Pick<Tx, 'execute'>,
  args: {
    projectId: string;
    issueId: string;
    holder: string;
    run: NamedRun | null;
    writer: CallerBox | null;
  },
): Promise<void> {
  const { holder, run, writer } = args;
  if (namesRun(holder, run)) return;
  const named = await sessionNamed(executor, args.projectId, holder);
  if (named && !named.ended && named.status !== 'queued') return;
  const over = await runSessionHoldersOf(executor, args.issueId);
  const deviceId = writer?.deviceId ?? null;
  const { seats } = await writerSeats(executor, writer, run);
  const ownSeat =
    holderIsSeatName(holder) &&
    (seats.includes(holder) ||
      (deviceId !== null &&
        PLUGIN_RUN_ID_IN_TREE.test(holder) &&
        over.some((h) => h.deviceId === deviceId)));
  if (!named && ownSeat) return;
  const seat =
    seats.length === 0
      ? []
      : deviceId
        ? [`your box's own seat (${seats.map((s) => `\`${s}\``).join(' or ')})`]
        : [`your own seat \`${seats[0]}\`, your account's id as \`GET /api/me\` answers it`];
  const valid = [
    ...(run ? [`the run this call names (${run.asked})`] : []),
    ...(over.length > 0 ? [`a run declared over it (${over.map((h) => h.runId).join(', ')})`] : []),
    'any declared run or open session of this project, by its session, run or box run id',
    ...seat,
  ];
  const why = named
    ? `names a run of this project that is ${named.ended ? `ended (\`${named.status}\`)` : 'queued, not admitted'}`
    : deviceId
      ? 'names no declared open run, no open session and no seat of the writer'
      : 'names no declared open run, no open session and not the seat of the writer, which is bound to no box';
  throw refuse(
    'LEASE_HOLDER_UNKNOWN',
    `the lease's holder \`${holder.slice(0, 200)}\` ${why}, so the lease would be held by nobody. Take it under ${valid.join('; or ')}.`,
    '/sessionContext/lease/holder',
  );
}
