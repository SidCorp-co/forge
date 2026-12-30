/** Only writer of `issue_leases`: a lease is taken by a conditional write the primary key can refuse (`ON CONFLICT DO NOTHING`), never a read then a write, so a race's loser is told no by Postgres. */

import {
  RUN_ISSUE_STATUSES_METADATA_KEY,
  RUN_ISSUES_METADATA_KEY,
  RUN_SESSION_KIND,
} from '@forge/contracts/agent-sessions';
import { ISSUE_TERMINAL_STATUSES } from '@forge/contracts/issue-machine';
import type { IssueTakeRefusalCode } from '@forge/contracts/issues';
import { TERMINAL_JOB_STATUSES, UNHELD_LIVE_JOB_STATUSES } from '@forge/contracts/job-machine';
import {
  LIVE_PIPELINE_RUN_STATUSES,
  TERMINAL_PIPELINE_RUN_STATUSES,
} from '@forge/contracts/run-machine';
import { type SQL, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client.js';
import { terminalAgentSessionStatuses } from '../db/schema.js';
import { liveIssueLeasesSql } from '../db/schema-issue-leases.js';
import { refuser } from '../lib/refusal.js';
import { JUDGING_RUN_ROLES, judgeOfRole } from './issue-resting.js';
import { lockProjectScope, refuseScopeHeldForKeys } from './issue-scope.js';

export const terminalSessionList = sql.join(
  terminalAgentSessionStatuses.map((s) => sql`${s}`),
  sql`, `,
);

const terminalJobList = sql.join(
  TERMINAL_JOB_STATUSES.map((s) => sql`${s}`),
  sql`, `,
);

const unheldLiveJobList = sql.join(
  UNHELD_LIVE_JOB_STATUSES.map((s) => sql`${s}`),
  sql`, `,
);

const terminalRunList = sql.join(
  TERMINAL_PIPELINE_RUN_STATUSES.map((s) => sql`${s}`),
  sql`, `,
);

const livePipelineRunList = sql.join(
  LIVE_PIPELINE_RUN_STATUSES.map((s) => sql`${s}`),
  sql`, `,
);

function issueLeaseHeldSql(
  projectId: SQL | string,
  issueKey: SQL | string,
  exceptRunId: string | null = null,
): SQL {
  const notThatRun =
    exceptRunId === null ? sql`` : sql` AND l.run_id IS DISTINCT FROM ${exceptRunId}`;
  return sql`EXISTS (
    SELECT 1
      FROM ${liveIssueLeasesSql()} l
     WHERE l.project_id = ${projectId}
       AND l.issue_key = ${issueKey}${notThatRun}
  )`;
}

export function issueWorkInFlightSql(args: {
  issueId: SQL | string;
  projectId: SQL | string;
  issueKey: SQL | string;
  exceptRunId?: string | null;
}): SQL {
  const run = args.exceptRunId ?? null;
  const jobOfOther = run === null ? sql`` : sql` AND wj.pipeline_run_id IS DISTINCT FROM ${run}`;
  const otherRun = run === null ? sql`` : sql` AND wr.id <> ${run}`;
  return sql`(
    EXISTS (
      SELECT 1 FROM jobs wj
       WHERE wj.issue_id = ${args.issueId}
         AND wj.status NOT IN (${terminalJobList})${jobOfOther}
    )
    OR EXISTS (
      SELECT 1 FROM pipeline_runs wr
       WHERE wr.issue_id = ${args.issueId}
         AND wr.status IN (${livePipelineRunList})${otherRun}
    )
    OR ${issueLeaseHeldSql(args.projectId, args.issueKey, run)}
  )`;
}

export function issueWorkMovingSql(args: {
  issueId: SQL | string;
  projectId: SQL | string;
  issueKey: SQL | string;
}): SQL {
  return sql`(
    EXISTS (
      SELECT 1 FROM jobs mj
       WHERE mj.issue_id = ${args.issueId}
         AND mj.status IN (${unheldLiveJobList})
    )
    OR EXISTS (
      SELECT 1 FROM pipeline_runs mr
       WHERE mr.issue_id = ${args.issueId}
         AND mr.status = 'running'
    )
    OR ${issueLeaseHeldSql(args.projectId, args.issueKey)}
  )`;
}

const overStatusList = sql.join(
  ISSUE_TERMINAL_STATUSES.map((s) => sql`${s}`),
  sql`, `,
);

/** A run opened over a closed issue took nothing but holds it once the issue reopens; a given-back key leaves `runIssues`, so does not hold. */
export function runSessionsDeclaredOverSql(args: {
  projectId: SQL | string;
  issueKey: SQL | string;
  exceptRunId?: string | null;
}): SQL {
  const notThatRun =
    args.exceptRunId == null ? sql`` : sql` AND dr.id IS DISTINCT FROM ${args.exceptRunId}`;
  return sql`(
    SELECT dr.id AS run_id, ds.id AS session_id, ds.device_id
      FROM pipeline_runs dr
      JOIN agent_sessions ds ON ds.pipeline_run_id = dr.id
     WHERE dr.project_id = ${args.projectId}
       AND ds.kind = ${RUN_SESSION_KIND}
       AND ds.status NOT IN (${terminalSessionList})
       AND (dr.metadata -> ${RUN_ISSUES_METADATA_KEY} ? (${args.issueKey})
            OR dr.metadata -> ${RUN_ISSUE_STATUSES_METADATA_KEY} ->> (${args.issueKey})
               IN (${overStatusList}))${notThatRun}
  )`;
}

export function issueRunDeclaredSql(args: {
  projectId: SQL | string;
  issueKey: SQL | string;
  exceptRunId?: string | null;
}): SQL {
  return sql`EXISTS (SELECT 1 FROM ${runSessionsDeclaredOverSql(args)} declared)`;
}

export function issueRunLiveSql(args: { projectId: SQL | string; issueKey: SQL | string }): SQL {
  return issueLeaseHeldSql(args.projectId, args.issueKey);
}

export interface IssueLeaseHolder {
  issueKey: string;
  deviceId: string;
  sessionId: string;
  runId: string;
  acquiredAt: string;
}

const refuse = refuser<IssueTakeRefusalCode>('ISSUE_TAKE_REFUSED');

interface LeaseRefusalHolder extends IssueLeaseHolder {
  boxRunId: string | null;
}

function refusalText(holders: LeaseRefusalHolder[], askingDeviceId: string): string {
  const lines = holders.map((h) => {
    const whose =
      h.deviceId === askingDeviceId
        ? `this same box (device ${h.deviceId}), under run session ${h.sessionId}`
        : `another box (device ${h.deviceId}), under run session ${h.sessionId}`;
    return `  ${h.issueKey} is held by ${whose}, taken at ${h.acquiredAt}`;
  });
  const ownOnly = holders.every((h) => h.deviceId === askingDeviceId);
  return [
    `issue lease held: ${holders.length} of the issues asked for are already being worked.`,
    ...lines,
    ...(ownOnly ? holders.map(ownHolderWayOut) : [ELSEWHERE_ADVICE]),
  ].join('\n');
}

const ELSEWHERE_ADVICE =
  'Open a run session over issues no live run session holds; the holder above is the box to ask.';

function ownHolderWayOut(h: LeaseRefusalHolder): string {
  const reads = `GET /api/agent-sessions/${h.sessionId}`;
  return h.boxRunId
    ? `Close that run with \`forge-runner run close ${h.boxRunId}\` before opening another over ${h.issueKey}; its session reads at ${reads}, and the lease goes once it is terminal.`
    : `Run session ${h.sessionId} was opened without a box run id, so no \`forge-runner run close\` names it: wait for it to be reaped; it reads at ${reads}.`;
}

async function holdersOf(
  executor: Pick<Tx, 'execute'>,
  args: { projectId: string; issueKeys: string[] },
): Promise<LeaseRefusalHolder[]> {
  if (args.issueKeys.length === 0) return [];
  const keyList = sql.join(
    args.issueKeys.map((k) => sql`${k}`),
    sql`, `,
  );
  const rows = (await executor.execute(sql`
    SELECT l.issue_key, l.device_id, l.session_id, l.run_id, l.acquired_at,
           r.metadata ->> 'boxRunId' AS box_run_id
      FROM ${liveIssueLeasesSql()} l
      LEFT JOIN pipeline_runs r ON r.id = l.run_id
     WHERE l.project_id = ${args.projectId}
       AND l.issue_key IN (${keyList})
     ORDER BY l.issue_key
  `)) as unknown as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    issueKey: String(r.issue_key),
    deviceId: String(r.device_id),
    sessionId: String(r.session_id),
    runId: String(r.run_id),
    acquiredAt: new Date(String(r.acquired_at)).toISOString(),
    boxRunId: typeof r.box_run_id === 'string' ? r.box_run_id : null,
  }));
}

const buildsSql = (run: SQL) => sql`COALESCE(regexp_replace(
  (SELECT jr.metadata ->> 'role' FROM pipeline_runs jr WHERE jr.id = ${run}), '^.*:', ''), '')
  NOT IN (${sql.join(
    Object.keys(JUDGING_RUN_ROLES).map((r) => sql`${r}`),
    sql`, `,
  )})`;

const siblingOf = (of: SQL) => sql`s.kind = ${RUN_SESSION_KIND}
  AND s.status NOT IN (${terminalSessionList})
  AND s.device_id = (SELECT me.device_id FROM agent_sessions me WHERE me.id = ${of})
  AND s.parent_session_id IS NOT NULL
  AND s.parent_session_id = (SELECT me.parent_session_id FROM agent_sessions me WHERE me.id = ${of})`;

/** A master builds one issue in parts: the first part's lease holds it for all and passes to a still-live part when it ends; another master's or box's holder is not shared. */
async function heldBySibling(
  executor: Tx,
  args: { projectId: string; sessionId: string; runId: string; keys: string[] },
): Promise<Set<string>> {
  if (args.keys.length === 0) return new Set();
  const rows = (await executor.execute(sql`
    SELECT l.issue_key
      FROM issue_leases l
      JOIN agent_sessions s ON s.id = l.session_id
     WHERE l.project_id = ${args.projectId}
       AND l.issue_key IN (${sql.join(
         args.keys.map((k) => sql`${k}`),
         sql`, `,
       )})
       AND s.id <> ${args.sessionId}
       AND ${siblingOf(sql`${args.sessionId}::uuid`)}
       AND ${buildsSql(sql`l.run_id`)}
       AND ${buildsSql(sql`${args.runId}::uuid`)}`)) as unknown as Array<{ issue_key: string }>;
  return new Set([...rows].map((r) => String(r.issue_key)));
}

export async function refuseLeaseHeldBeforeOpen(
  executor: Pick<Tx, 'execute'>,
  args: {
    projectId: string;
    deviceId: string;
    masterSessionId: string | null;
    role?: string;
    keys: string[];
  },
): Promise<void> {
  const keys = [...new Set(args.keys)].sort();
  if (keys.length === 0) return;
  const holders = await holdersOf(executor, { projectId: args.projectId, issueKeys: keys });
  if (holders.length === 0) return;
  const builds = !args.role || judgeOfRole(args.role) === null;
  const shared = new Set<string>();
  if (builds && args.masterSessionId) {
    const rows = (await executor.execute(sql`
      SELECT s.id FROM agent_sessions s
       WHERE s.id IN (${sql.join(
         holders.map((h) => sql`${h.sessionId}::uuid`),
         sql`, `,
       )})
         AND s.kind = ${RUN_SESSION_KIND}
         AND s.device_id = ${args.deviceId}
         AND s.parent_session_id = ${args.masterSessionId}
         AND ${buildsSql(sql`s.pipeline_run_id`)}
    `)) as unknown as Array<{ id: string }>;
    for (const r of rows) shared.add(String(r.id));
  }
  const refused = holders.filter((h) => !shared.has(h.sessionId));
  if (refused.length > 0) {
    throw refuse('ISSUE_LEASE_HELD', refusalText(refused, args.deviceId)).withDetails({
      holders: refused,
    });
  }
}

export async function passIssueLease(
  executor: Pick<Tx, 'execute'>,
  args: { projectId: string; issueKey: string; fromRunId: string },
): Promise<string | null> {
  const rows = (await executor.execute(sql`
    UPDATE issue_leases l
       SET session_id = heir.session_id, run_id = heir.run_id, device_id = heir.device_id
      FROM (
        SELECT s.id AS session_id, r.id AS run_id, s.device_id
          FROM agent_sessions s
          JOIN pipeline_runs r ON r.id = s.pipeline_run_id
          JOIN issue_leases held ON held.project_id = ${args.projectId}
                                AND held.issue_key = ${args.issueKey}
                                AND held.run_id = ${args.fromRunId}
         WHERE r.id <> ${args.fromRunId}
           AND COALESCE(r.metadata -> ${RUN_ISSUES_METADATA_KEY}, '[]'::jsonb) ? ${args.issueKey}
           AND ${siblingOf(sql`held.session_id`)}
         ORDER BY s.started_at NULLS LAST, s.id
         LIMIT 1
      ) heir
     WHERE l.project_id = ${args.projectId}
       AND l.issue_key = ${args.issueKey}
       AND l.run_id = ${args.fromRunId}
    RETURNING heir.run_id`)) as unknown as Array<{ run_id: string }>;
  return rows[0] ? String(rows[0].run_id) : null;
}

export async function takeIssueLeases(
  executor: Tx,
  args: {
    projectId: string;
    deviceId: string;
    sessionId: string;
    runId: string;
    issueKeys: string[];
  },
): Promise<void> {
  const keys = [...new Set(args.issueKeys)].sort();
  if (keys.length === 0) return;

  // Under the project scope lock, so two opens over designs that meet cannot both read the other as absent.
  await lockProjectScope(executor, args.projectId);
  await refuseScopeHeldForKeys(executor, {
    projectId: args.projectId,
    keys,
    door: 'a run session over these issues',
    filter: { exceptRunId: args.runId },
  });

  // One key at a time, in key order, or two openers can invert and Postgres answers with a deadlock abort instead of the refusal.
  const take = async (key: string): Promise<boolean> => {
    await executor.execute(sql`
      DELETE FROM issue_leases l
       USING agent_sessions ls, pipeline_runs lr
       WHERE ls.id = l.session_id
         AND lr.id = l.run_id
         AND l.project_id = ${args.projectId}
         AND l.issue_key = ${key}
         AND (ls.status IN (${terminalSessionList}) OR lr.status IN (${terminalRunList}))
    `);
    const taken = (await executor.execute(sql`
      INSERT INTO issue_leases (project_id, issue_key, device_id, session_id, run_id)
      VALUES (${args.projectId}, ${key}, ${args.deviceId}, ${args.sessionId}, ${args.runId})
      ON CONFLICT (project_id, issue_key) DO NOTHING
      RETURNING issue_key
    `)) as unknown as Array<{ issue_key: string }>;
    return taken.length > 0;
  };

  let lost: string[] = [];
  for (const key of keys) if (!(await take(key))) lost.push(key);
  if (lost.length === 0) return;
  const shared = await heldBySibling(executor, { ...args, keys: lost });
  lost = lost.filter((k) => !shared.has(k));
  if (lost.length === 0) return;

  // A holder whose session ended between the insert and this read is gone: take the key again rather than refuse naming it.
  let holders = await holdersOf(executor, { projectId: args.projectId, issueKeys: lost });
  const vacated = lost.filter((k) => !holders.some((h) => h.issueKey === k));
  if (vacated.length > 0) {
    const retaken = new Set<string>();
    for (const key of vacated) if (await take(key)) retaken.add(key);
    lost = lost.filter((k) => !retaken.has(k));
    if (lost.length === 0) return;
    holders = await holdersOf(executor, { projectId: args.projectId, issueKeys: lost });
  }
  throw refuse('ISSUE_LEASE_HELD', refusalText(holders, args.deviceId)).withDetails({ holders });
}

export type IssueLeaseRelease =
  | { released: true; projectId: string; runId: string }
  | { released: false; reason: 'not_held'; projectIds: [] }
  | { released: false; reason: 'ambiguous'; projectIds: string[] }
  | { released: false; reason: 'run_unnamed'; holder: { sessionId: string; runId: string } };

/** A give-back naming no session cannot tell this box's runs apart (an older run's close took a newer run's lease), so it removes only an ended session's lease. */
export async function releaseIssueLeaseRow(
  executor: Tx,
  args: {
    deviceId: string;
    issueKey: string;
    projectId?: string | null;
    sessionId?: string | null;
  },
): Promise<IssueLeaseRelease> {
  const inProject = args.projectId ? sql`AND l.project_id = ${args.projectId}` : sql.empty();
  const ofSession = args.sessionId ? sql`AND l.session_id = ${args.sessionId}` : sql.empty();
  const candidates = (await executor.execute(sql`
    SELECT l.project_id, l.session_id, l.run_id,
           (ls.status NOT IN (${terminalSessionList}) AND lr.status NOT IN (${terminalRunList})) AS live
      FROM issue_leases l
      JOIN agent_sessions ls ON ls.id = l.session_id
      JOIN pipeline_runs lr ON lr.id = l.run_id
     WHERE l.device_id = ${args.deviceId}
       AND l.issue_key = ${args.issueKey}
       ${inProject}
       ${ofSession}
     ORDER BY l.project_id
       FOR UPDATE OF l
  `)) as unknown as Array<Record<string, unknown>>;
  const projectIds = candidates.map((r) => String(r.project_id));

  if (projectIds.length === 0) return { released: false, reason: 'not_held', projectIds: [] };
  if (projectIds.length > 1) return { released: false, reason: 'ambiguous', projectIds };

  const row = candidates[0] as Record<string, unknown>;
  const sessionId = String(row.session_id);
  const runId = String(row.run_id);
  if (!args.sessionId && row.live === true) {
    return { released: false, reason: 'run_unnamed', holder: { sessionId, runId } };
  }

  const projectId = projectIds[0] as string;
  await executor.execute(sql`
    DELETE FROM issue_leases
     WHERE project_id = ${projectId}
       AND issue_key = ${args.issueKey}
       AND device_id = ${args.deviceId}
       AND session_id = ${sessionId}
  `);
  return { released: true, projectId, runId };
}

export async function releaseLeasesOfRuns(
  executor: Pick<Tx, 'execute'>,
  runIds: string[],
): Promise<number> {
  if (runIds.length === 0) return 0;
  const ids = sql.join(
    runIds.map((r) => sql`${r}::uuid`),
    sql`, `,
  );
  const held = (await executor.execute(sql`
    SELECT project_id, issue_key, run_id FROM issue_leases WHERE run_id IN (${ids})
  `)) as unknown as Array<{ project_id: string; issue_key: string; run_id: string }>;
  for (const l of held) {
    await passIssueLease(executor, {
      projectId: String(l.project_id),
      issueKey: String(l.issue_key),
      fromRunId: String(l.run_id),
    });
  }
  const gone = (await executor.execute(sql`
    DELETE FROM issue_leases WHERE run_id IN (${ids}) RETURNING issue_key
  `)) as unknown as unknown[];
  return gone.length;
}

export async function sweepEndedIssueLeases(executor: Db | Tx): Promise<number> {
  const ended = (await executor.execute(sql`
    SELECT l.run_id, l.project_id, l.issue_key, (lr.status IN (${terminalRunList})) AS run_ended
      FROM issue_leases l
      JOIN agent_sessions ls ON ls.id = l.session_id
      JOIN pipeline_runs lr ON lr.id = l.run_id
     WHERE ls.status IN (${terminalSessionList}) OR lr.status IN (${terminalRunList})
  `)) as unknown as Array<{
    run_id: string;
    project_id: string;
    issue_key: string;
    run_ended: boolean;
  }>;
  for (const l of ended) {
    if (!l.run_ended) continue;
    await passIssueLease(executor, {
      projectId: String(l.project_id),
      issueKey: String(l.issue_key),
      fromRunId: String(l.run_id),
    });
  }
  const runIds = [...new Set(ended.map((r) => String(r.run_id)))];
  if (runIds.length === 0) return 0;
  // Only the ended leases: a run still live whose session ended loses that lease alone.
  let removed = 0;
  for (const runId of runIds) {
    const gone = (await executor.execute(sql`
      DELETE FROM issue_leases l
       USING agent_sessions ls, pipeline_runs lr
       WHERE l.run_id = ${runId}::uuid
         AND ls.id = l.session_id AND lr.id = l.run_id
         AND (ls.status IN (${terminalSessionList}) OR lr.status IN (${terminalRunList}))
      RETURNING l.issue_key`)) as unknown as unknown[];
    removed += gone.length;
  }
  return removed;
}
