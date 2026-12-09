/**
 * Who is working one issue — asked once, answered once, fleet-wide (ISS-1109).
 *
 * This module is the only writer of `issue_leases` and the only place the SQL
 * for "is this issue being worked" is written: asked four ways, one of them
 * filtering on the asker, box B was told an issue box A was running was free.
 *
 * A lease is taken by a conditional write the primary key can refuse, never by
 * a read followed by a write: `takeIssueLeases` clears rows whose session is
 * already terminal and then inserts with `ON CONFLICT DO NOTHING`, so the loser
 * of a race is told no by Postgres rather than by a check that raced.
 *
 * `(project_id, issue_key)` is the identity on every path, take and give-back
 * alike, and `resolveLeaseKey` is where a caller's key becomes that pair.
 * naming -> packages/core/src/issues/session-claim.ts — which RUN may write a record.
 */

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
import { JUDGING_RUN_ROLES } from './issue-resting.js';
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

/** Held-ness is the row AND a non-terminal session (`liveIssueLeasesSql`). `docs/modules/issues/issue-lease.md`. */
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

/** A non-terminal job, a pipeline run over it, or a held lease — all three. */
export function issueWorkInFlightSql(args: {
  issueId: SQL | string;
  projectId: SQL | string;
  issueKey: SQL | string;
  /** A run whose own job, run row and fleet lease are not counted: the one handing the issue back. */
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

/**
 * Whether a box is moving the issue now (ISS-1213), narrower than {@link issueWorkInFlightSql}: a
 * `held` job waits on a person and a `paused` run on a resume, so neither puts a box on it.
 */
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

/**
 * The run sessions that have not ended and were declared over the issue, as rows
 * (`run_id`, `session_id`, `device_id`): a run carrying it (`runIssues`, a take not given back), or
 * a run its open stamped the issue over (`runIssueStatuses` closed or dropped), which took nothing
 * because its issue was over (`devices/run-session.ts:declaredOverClosedWork`) and holds it once it
 * reopens (ISS-589). A take over an issue at rest is refused `ISSUE_AT_REST`, so only a run that took
 * nothing carries that stamp; a queued declaration stamps no status and a given-back key leaves
 * `runIssues`, so neither holds.
 */
export function runSessionsDeclaredOverSql(args: {
  projectId: SQL | string;
  issueKey: SQL | string;
  /** A run not counted: the one handing the issue back. */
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

/**
 * Whether a run session that has not ended was declared over the issue: the run ledger's own
 * record that a box has it in hand, which a rescue reads as no wake lost (eco round 4, #46), and the
 * holder guards read as a holder (`runSessionsDeclaredOverSql`).
 */
export function issueRunDeclaredSql(args: {
  projectId: SQL | string;
  issueKey: SQL | string;
  exceptRunId?: string | null;
}): SQL {
  return sql`EXISTS (SELECT 1 FROM ${runSessionsDeclaredOverSql(args)} declared)`;
}

/** Whether a run session holds the issue now: the fleet lease of a run that has not ended. */
export function issueRunLiveSql(args: { projectId: SQL | string; issueKey: SQL | string }): SQL {
  return issueLeaseHeldSql(args.projectId, args.issueKey);
}

/** One issue's holder, as the refusal and the lease endpoint report it. */
export interface IssueLeaseHolder {
  issueKey: string;
  deviceId: string;
  sessionId: string;
  runId: string;
  acquiredAt: string;
}

const refuse = refuser<IssueTakeRefusalCode>('ISSUE_TAKE_REFUSED');

/**
 * A holder as a refusal names it: with the id the box that declared the run knows it by
 * (`pipeline_runs.metadata.boxRunId`), null for a session opened without one.
 */
interface LeaseRefusalHolder extends IssueLeaseHolder {
  boxRunId: string | null;
}

/** What a refused box is told, which differs by who holds. */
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

/**
 * The way out of a lease this same box holds: the command that ends the holding run, and where its
 * session reads. A box ends a closed run's session at core when the close is sent, or on its next
 * sweep where core could not take it then (ISS-929).
 */
function ownHolderWayOut(h: LeaseRefusalHolder): string {
  const reads = `GET /api/agent-sessions/${h.sessionId}`;
  return h.boxRunId
    ? `Close that run with \`forge-runner run close ${h.boxRunId}\` before opening another over ${h.issueKey}; its session reads at ${reads}, and the lease goes once it is terminal.`
    : `Run session ${h.sessionId} was opened without a box run id, so no \`forge-runner run close\` names it: wait for it to be reaped; it reads at ${reads}.`;
}

/** The holders of these keys, whoever they are, for a refusal or a read. */
async function holdersOf(
  executor: Tx,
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

/** Whether the run row `run` builds: a judge (`qa`, `reviewer`, either prefixed) waits behind a builder. */
const buildsSql = (run: SQL) => sql`COALESCE(regexp_replace(
  (SELECT jr.metadata ->> 'role' FROM pipeline_runs jr WHERE jr.id = ${run}), '^.*:', ''), '')
  NOT IN (${sql.join(
    Object.keys(JUDGING_RUN_ROLES).map((r) => sql`${r}`),
    sql`, `,
  )})`;

/** `s` is a live run session of the same master, on the same box, as the session `of` names. */
const siblingOf = (of: SQL) => sql`s.kind = ${RUN_SESSION_KIND}
  AND s.status NOT IN (${terminalSessionList})
  AND s.device_id = (SELECT me.device_id FROM agent_sessions me WHERE me.id = ${of})
  AND s.parent_session_id IS NOT NULL
  AND s.parent_session_id = (SELECT me.parent_session_id FROM agent_sessions me WHERE me.id = ${of})`;

/**
 * The keys of `keys` a live run of the same master on the same box holds (ISS-1245), where both runs
 * build. A master builds one issue in parts, each part a run of its own in its own tree and each
 * taking a subagent slot;
 * the first part's lease holds the issue for all of them, and passes to a part still live when it
 * ends ({@link passIssueLease}). A holder of any other master, or on another box, is not shared.
 */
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

/**
 * Pass the lease the ended run `fromRunId` held on `issueKey` to a live run of its master on its box
 * that carries the key too: a part of the issue still being built (ISS-1245). Returns the run it
 * passed to, or null where none carries it and the lease lapses with its holder as before.
 */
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

/**
 * Take every key of one group, or none, inside the caller's transaction.
 * Per-key and in sorted order; why that is not the same as a sorted whole-group
 * DELETE+INSERT: `docs/modules/issues/issue-lease.md`.
 */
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

  // Under the project scope lock, so two opens over issues whose designs meet cannot both read the
  // other as absent: the second is refused ISSUE_SCOPE_HELD and rolls back with nothing taken.
  await lockProjectScope(executor, args.projectId);
  await refuseScopeHeldForKeys(executor, {
    projectId: args.projectId,
    keys,
    door: 'a run session over these issues',
    filter: { exceptRunId: args.runId },
  });

  // One key at a time, in key order, or two openers can invert and Postgres answers with a deadlock
  // abort instead of the refusal. A lease of an ended session is cleared before the take.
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

  // A holder whose session ended between the insert and this read is gone: take that key again
  // rather than refuse naming a holder that does not exist.
  let holders = await holdersOf(executor, { projectId: args.projectId, issueKeys: lost });
  const vacated = lost.filter((k) => !holders.some((h) => h.issueKey === k));
  if (vacated.length > 0) {
    const retaken = new Set<string>();
    for (const key of vacated) if (await take(key)) retaken.add(key);
    lost = lost.filter((k) => !retaken.has(k));
    if (lost.length === 0) return;
    holders = await holdersOf(executor, { projectId: args.projectId, issueKeys: lost });
  }
  // The holders ride the refusal as data too, so a box tells its own ended run from another's
  // without reading the sentence (ISS-929).
  throw refuse('ISSUE_LEASE_HELD', refusalText(holders, args.deviceId)).withDetails({ holders });
}

/** What a give-back did, or why it did nothing. */
export type IssueLeaseRelease =
  | { released: true; projectId: string; runId: string }
  | { released: false; reason: 'not_held'; projectIds: [] }
  | { released: false; reason: 'ambiguous'; projectIds: string[] }
  | { released: false; reason: 'run_unnamed'; holder: { sessionId: string; runId: string } };

/**
 * Give one issue's lease back, for the project it was taken for and the run session that took it,
 * and no other. The identity is settled before anything is removed, so `not_held`, `ambiguous` and
 * `run_unnamed` are answers rather than deletes; `device_id` narrows and never identifies.
 *
 * A give-back naming its session reaches only that session's row. One naming none cannot tell this
 * box's runs apart (ISS-752: an older run's close took a newer run's lease on the same key), so it
 * removes only a lease whose session has ended and answers `run_unnamed` over a live one. Why, and
 * the executor: `docs/modules/issues/issue-lease.md`.
 */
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

/**
 * Give back every lease the runs `runIds` hold, as those runs reach a terminal status (ISS-1706).
 * A key a live run of the same master still carries passes to that run first ({@link passIssueLease});
 * every other lease of those runs is removed. Run inside the transaction that closes the runs, so
 * no reader sees the run ended and its lease standing.
 */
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

/**
 * The sweep behind {@link releaseLeasesOfRuns}: every lease whose run or session is already
 * terminal is given back, so a path that ends a run without naming its lease cannot strand the
 * issue (ISS-1706). Terminal is monotone, so a row this reads can never belong to live work.
 * Answers the leases removed.
 */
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
  // a part of the issue a live sibling still builds keeps it (ISS-1245)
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
