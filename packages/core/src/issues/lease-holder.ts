// A holder is the call's run, an open run or session of the project, or its writer's own seat (ISS-2410).

import { MASTER_SESSION_KIND } from '@forge/contracts/agent-sessions';
import type { IssueUpdateRefusalCode } from '@forge/contracts/issues';
import { sql } from 'drizzle-orm';
import { currentPatScope, type NamedRun } from '../credentials/pat-scope.js';
import type { Tx } from '../db/client.js';
import { refuser } from '../lib/refusal.js';
import type { CallerBox } from './caller-box.js';
import { terminalSessionList } from './issue-lease.js';
import { runSessionHoldersOf } from './run-holder.js';
import { holderIsSeatName, leaseHolderOf } from './session-claim.js';

const refuse = refuser<IssueUpdateRefusalCode>('ISSUE_UPDATE_REFUSED');

const namesRun = (holder: string, run: NamedRun | null) =>
  run !== null && [run.asked, run.sessionId, run.runId, run.boxRunId].includes(holder);

/**
 * The seats a box leases under, named for the box: `forge-master-` and its name, or its name less a
 * trailing `-<word>` (box `sid-xeon-1-dev` leases as `forge-master-sid-xeon-1`).
 */
export function boxSeats(boxName: string): string[] {
  const name = boxName.toLowerCase().replace(/[^\w.:@+-]+/gu, '-');
  const stem = name.replace(/-[^-]+$/u, '');
  return [...new Set([stem, name])].filter((s) => s.length > 0).map((s) => `forge-master-${s}`);
}

/** A forge-plugin run's own id (`iss-<n>[+<n>...]-<8 hex>`), minted into the tree its run works in. */
const PLUGIN_RUN_ID = /^iss-\d+(\+\d+)*-[0-9a-f]{8}$/u;

/**
 * Whether `holder` is a seat the box already leases under in the project, or one a live master of
 * the project leases under, which its pane may write through another box's token (ISS-1109).
 */
async function seatHeld(
  executor: Pick<Tx, 'execute'>,
  args: { projectId: string; deviceId: string; holder: string },
): Promise<boolean> {
  const rows = (await executor.execute(sql`
    SELECT 1
      FROM issue_work_state w
      JOIN issues i ON i.id = w.issue_id
     WHERE w.lease_holder = ${args.holder} AND i.project_id = ${args.projectId}
       AND (w.lease_device_id = ${args.deviceId} OR EXISTS (
             SELECT 1 FROM agent_sessions ms
              WHERE ms.device_id = w.lease_device_id AND ms.project_id = ${args.projectId}
                AND ms.kind = ${MASTER_SESSION_KIND} AND ms.status NOT IN (${terminalSessionList})))
     LIMIT 1
  `)) as unknown as unknown[];
  return rows.length > 0;
}

async function boxSeatsOf(executor: Pick<Tx, 'execute'>, deviceId: string): Promise<string[]> {
  const [row] = (await executor.execute(
    sql`SELECT name FROM devices WHERE id = ${deviceId}`,
  )) as unknown as Array<{ name: string }>;
  return row ? boxSeats(row.name) : [];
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
  const seats = deviceId ? await boxSeatsOf(executor, deviceId) : [];
  // a call from no box leases under its own token, which alone then holds it (`callerHolds`)
  const ownSeat =
    holderIsSeatName(holder) &&
    (deviceId === null ||
      seats.includes(holder) ||
      (PLUGIN_RUN_ID.test(holder) && over.some((h) => h.deviceId === deviceId)) ||
      (await seatHeld(executor, { projectId: args.projectId, deviceId, holder })));
  if (!named && ownSeat) return;
  const seat = deviceId
    ? [`your box's own seat (${seats.map((s) => `\`${s}\``).join(' or ')})`]
    : ["your own seat's name, one word of at most 100 letters, digits and `_ . : @ + -`"];
  const valid = [
    ...(run ? [`the run this call names (${run.asked})`] : []),
    ...(over.length > 0 ? [`a run declared over it (${over.map((h) => h.runId).join(', ')})`] : []),
    'any declared run or open session of this project, by its session, run or box run id',
    ...seat,
  ];
  const why = named
    ? `names a run of this project that is ${named.ended ? `ended (\`${named.status}\`)` : 'queued, not admitted'}`
    : 'names no declared open run, no open session and no seat of the writer';
  throw refuse(
    'LEASE_HOLDER_UNKNOWN',
    `the lease's holder \`${holder.slice(0, 200)}\` ${why}, so the lease would be held by nobody. Take it under ${valid.join('; or ')}.`,
    '/sessionContext/lease/holder',
  );
}
