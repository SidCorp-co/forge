import { RUN_GIVEN_METADATA_KEY, RUN_GROUP_METADATA_KEY } from '@forge/contracts/agent-sessions';
import {
  LIVE_PIPELINE_RUN_STATUSES,
  TERMINAL_PIPELINE_RUN_STATUSES,
} from '@forge/contracts/run-machine';
import {
  RUN_EVENTS_MAX,
  RUN_LIVE_STATES,
  type RunActorType,
  type RunAttemptRow,
  type RunEvent,
  type RunEventEntity,
  type RunGiven,
  type RunLiveState,
  type RunStanding,
  type RunStandingDetail,
  type RunStandingList,
  type RunStandingScope,
} from '@forge/contracts/run-standing';
import { say, sayEn } from '@forge/contracts/said';
import { needsViewer } from '@forge/contracts/standing';
import { type SQL, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { memoizedPerId, rowsPerId, rowsPerProject } from '../db/read-memo.js';
import { readRunWrites } from '../issues/index.js';
import { activeIssuePrefix } from '../issues/issue-prefix-read.js';
import { canonicalIssueKey } from '../lib/issue-ref.js';
import { canonicalIssueKeySql, runGroupHolds } from '../lib/issue-run-group.js';
import { peopleOf } from '../lib/people.js';
import { BASE_COLUMNS, type BaseRun, gatherFacts, MASTER_RUN_SQL, RUN_SCOPE_SQL } from './facts.js';
import { leasedBuildsOf } from './leased-builds.js';
import { runStandingOf, type StandingContext } from './standing.js';
import { contextFor, type RunViewer } from './viewer-context.js';

const rowsOf = <T>(r: unknown) => [...(r as Iterable<T>)];
const inList = (values: readonly string[]) =>
  sql.join(
    values.map((v) => sql`${v}`),
    sql`, `,
  );
const LIVE_SQL = sql`r.status IN (${inList(LIVE_PIPELINE_RUN_STATUSES)})`;
const SCOPE_SQL: Record<RunStandingScope, SQL> = {
  live: LIVE_SQL,
  finished: sql`r.status IN (${inList(TERMINAL_PIPELINE_RUN_STATUSES)})`,
  all: sql`true`,
};

const SCOPE_RULE = sayEn(say('runs.list.scopeRule'));

/** How many live runs a project's standing counts by state at most. */
const LIVE_MOST = 10_000;

async function baseRuns(
  projectId: string,
  where: SQL,
  limit: number,
  offset: number,
): Promise<BaseRun[]> {
  return rowsOf<BaseRun>(
    await db.execute(sql`
      SELECT ${BASE_COLUMNS}
        FROM pipeline_runs r LEFT JOIN issues i ON i.id = r.issue_id
       WHERE r.project_id = ${projectId} AND ${RUN_SCOPE_SQL} AND ${where}
       ORDER BY r.started_at DESC, r.id
       LIMIT ${limit} OFFSET ${offset}`),
  );
}

/**
 * A project's runs in `scope`, newest first, from `offset` for `limit`; every project asked with it
 * read in one statement (ISS-1070 r6), each project's ranked inside it as its own read ranks them.
 */
function scopedRuns(
  projectId: string,
  scope: RunStandingScope,
  limit: number,
  offset: number,
): Promise<BaseRun[]> {
  return rowsPerProject(
    `baseRuns:${scope}:${limit}:${offset}`,
    projectId,
    async (ids) =>
      rowsOf<BaseRun>(
        await db.execute(sql`
          SELECT ${BASE_COLUMNS}
            FROM pipeline_runs r LEFT JOIN issues i ON i.id = r.issue_id
           WHERE r.id IN (
             SELECT id FROM (
               SELECT r.id, row_number() OVER (
                        PARTITION BY r.project_id ORDER BY r.started_at DESC, r.id) AS rank
                 FROM pipeline_runs r
                WHERE r.project_id IN (${inList(ids)}) AND ${RUN_SCOPE_SQL} AND ${SCOPE_SQL[scope]}
             ) ranked WHERE rank > ${offset} AND rank <= ${offset + limit})
           ORDER BY r.started_at DESC, r.id`),
      ),
    (r) => r.project_id,
  );
}

async function standingsOf(
  projectId: string,
  base: BaseRun[],
  ctx: StandingContext,
): Promise<RunStanding[]> {
  const prefix = await activeIssuePrefix(projectId);
  const facts = await gatherFacts(prefix, base);
  return facts.map((f) => runStandingOf(f, ctx));
}

async function countsOf(projectId: string) {
  // every project's asks before the quiet point are one read (ISS-1070 r6)
  const [row] = await rowsPerProject(
    'runCounts',
    projectId,
    async (ids) =>
      rowsOf<{
        project_id: string;
        live: number;
        finished: number;
        interactive: number;
        masters: number;
      }>(
        await db.execute(sql`
          SELECT r.project_id,
                 count(*) FILTER (WHERE ${RUN_SCOPE_SQL} AND ${LIVE_SQL})::int AS live,
                 count(*) FILTER (WHERE ${RUN_SCOPE_SQL} AND NOT (${LIVE_SQL}))::int AS finished,
                 count(*) FILTER (WHERE r.kind = 'interactive')::int AS interactive,
                 count(*) FILTER (WHERE r.kind <> 'interactive' AND ${MASTER_RUN_SQL})::int AS masters
            FROM pipeline_runs r WHERE r.project_id IN (${inList(ids)})
           GROUP BY r.project_id`),
      ),
    (r) => r.project_id,
  );
  return row ?? { live: 0, finished: 0, interactive: 0, masters: 0 };
}

export async function listRunStanding(
  projectId: string,
  opts: { scope: RunStandingScope; limit: number; offset: number },
  viewer: RunViewer | null,
): Promise<RunStandingList> {
  const { master, ctx } = await contextFor(projectId, viewer);
  // a first page of the live runs is the head of every live run, in the one order both rank by: read
  // once, not again as a page beside it (ISS-1070 r18: the home sent the live runs twice a read)
  const livePage = opts.scope === 'live' && opts.offset === 0 && opts.limit < LIVE_MOST;
  const [counts, liveBase, page, prefix] = await Promise.all([
    countsOf(projectId),
    scopedRuns(projectId, 'live', LIVE_MOST, 0),
    livePage ? null : scopedRuns(projectId, opts.scope, opts.limit + 1, opts.offset),
    activeIssuePrefix(projectId),
  ]).then(([c, live, p, x]) => [c, live, p ?? live.slice(0, opts.limit + 1), x] as const);
  const [items, live, leased] = await Promise.all([
    standingsOf(projectId, page.slice(0, opts.limit), ctx),
    standingsOf(projectId, liveBase, ctx),
    leasedBuildsOf(projectId, prefix, ctx.now),
  ]);
  const liveByState = Object.fromEntries(RUN_LIVE_STATES.map((s) => [s, 0])) as Record<
    RunLiveState,
    number
  >;
  for (const r of live) {
    if ((RUN_LIVE_STATES as readonly string[]).includes(r.state))
      liveByState[r.state as RunLiveState] += 1;
  }
  const total =
    opts.scope === 'live'
      ? counts.live
      : opts.scope === 'finished'
        ? counts.finished
        : counts.live + counts.finished;
  return {
    generatedAt: ctx.now.toISOString(),
    projectId,
    scope: opts.scope,
    scopeRule: SCOPE_RULE,
    says: { scopeRule: say('runs.list.scopeRule') },
    items,
    total,
    limit: opts.limit,
    offset: opts.offset,
    hasMore: page.length > opts.limit,
    counts: {
      live: counts.live,
      finished: counts.finished,
      liveByState,
      needsViewer: live.filter(needsViewer).length,
      held: live.filter((r) => r.holder.source === 'held').length,
    },
    excluded: [
      {
        what: 'interactive',
        count: counts.interactive,
        rule: sayEn(say('runs.list.excludedChat')),
        says: { rule: say('runs.list.excludedChat') },
      },
      {
        what: 'master',
        count: counts.masters,
        rule: sayEn(say('runs.list.excludedMaster')),
        says: { rule: say('runs.list.excludedMaster') },
      },
    ],
    master,
    leased,
  };
}

async function eventsOf(run: RunStanding): Promise<{ events: RunEvent[]; hasMore: boolean }> {
  const arms: SQL[] = [sql`(entity = 'run' AND entity_id = ${run.id}::uuid)`];
  if (run.sessionId) arms.push(sql`(entity = 'session' AND entity_id = ${run.sessionId}::uuid)`);
  if (run.job) arms.push(sql`(entity = 'job' AND entity_id = ${run.job.id}::uuid)`);
  const rows = rowsOf<Record<string, unknown>>(
    await db.execute(sql`
      SELECT id, entity, from_status, to_status, reason, actor_type, actor_agency, actor_id, source, created_at
        FROM kernel_transitions
       WHERE ${sql.join(arms, sql` OR `)}
       ORDER BY created_at, id
       LIMIT ${RUN_EVENTS_MAX + 1}`),
  );
  const users = rows.flatMap((r) =>
    r.actor_type === 'user' && r.actor_id ? [String(r.actor_id)] : [],
  );
  const names = await peopleOf(users);
  const events = rows.slice(0, RUN_EVENTS_MAX).map(
    (r): RunEvent => ({
      id: String(r.id),
      at: new Date(String(r.created_at)).toISOString(),
      entity: r.entity as RunEventEntity,
      from: r.from_status == null ? null : String(r.from_status),
      to: String(r.to_status),
      reason: r.reason == null ? null : String(r.reason),
      actor: {
        type: r.actor_type as RunActorType,
        agency: r.actor_agency === 'human' ? 'human' : 'agent',
        name:
          r.actor_type === 'user' && r.actor_id
            ? (names.get(String(r.actor_id))?.name ?? null)
            : null,
      },
      source: String(r.source),
    }),
  );
  return { events, hasMore: rows.length > RUN_EVENTS_MAX };
}

/** The latest run of each issue, read as `GET runs/standing` reads it (workflow-step-health `in-runs`). A run
 *  session's row names no issue and carries its issues as a group, so an issue's runs are read through the
 *  group as well, by the canonical key (ISS-992). */
/**
 * The newest run in scope of each of `issueIds`, its own or one whose run group holds it, inside the
 * issue's own project: every issue asked before a read's quiet point, of every project, in one
 * statement (`db/read-memo.ts:memoizedPerId`). A run group is weighed only over the runs that carry
 * one, read once a project, where each issue weighed every run of its project (ISS-1070 r8: 162
 * thousand buffers for 88 issues).
 */
const RUN_GROUP_KEY_SQL = sql.raw(`'${RUN_GROUP_METADATA_KEY}'`);

function latestRunOfEach(
  issueIds: readonly string[],
): Promise<Map<string, { project_id: string; run_id: string }>> {
  return memoizedPerId('latestRunOfIssue', issueIds, async (some) => {
    const rows = rowsOf<{ issue_id: string; project_id: string; run_id: string }>(
      await db.execute(sql`
        WITH asked AS (
          SELECT i.id, i.project_id, ${canonicalIssueKeySql(sql`i.iss_seq`)} AS key
            FROM issues i WHERE i.id::text IN (${inList(some)})),
        grouped AS MATERIALIZED (
          SELECT r.id, r.project_id, r.started_at, r.metadata FROM pipeline_runs r
           WHERE r.project_id IN (SELECT DISTINCT project_id FROM asked)
             AND r.metadata ? ${RUN_GROUP_KEY_SQL} AND ${RUN_SCOPE_SQL})
        SELECT DISTINCT ON (x.issue_id) x.issue_id, x.project_id, x.run_id FROM (
          SELECT a.id AS issue_id, a.project_id, r.id AS run_id, r.started_at
            FROM asked a JOIN pipeline_runs r ON r.issue_id = a.id AND r.project_id = a.project_id
           WHERE ${RUN_SCOPE_SQL}
          UNION ALL
          SELECT a.id, a.project_id, g.id, g.started_at
            FROM asked a JOIN grouped g ON g.project_id = a.project_id
             AND ${runGroupHolds(sql`g.metadata`, sql`a.key`)}
        ) x
        ORDER BY x.issue_id, x.started_at DESC, x.run_id`),
    );
    return new Map(rows.map((r) => [r.issue_id, r]));
  });
}

export async function latestRunsOfIssues(
  projectId: string,
  issueIds: readonly string[],
  viewer: RunViewer | null,
): Promise<{ issueId: string; run: RunStanding }[]> {
  if (issueIds.length === 0) return [];
  const latest = [...(await latestRunOfEach(issueIds)).entries()]
    .filter(([, l]) => l.project_id === projectId)
    .map(([issue_id, l]) => ({ issue_id, run_id: l.run_id }));
  if (latest.length === 0) return [];
  const runIds = [...new Set(latest.map((l) => l.run_id))];
  // every project's latest runs in one statement, as their issues' (ISS-1070 r8)
  const base = (
    await rowsPerId(
      'baseRunById',
      runIds,
      async (some) =>
        rowsOf<BaseRun>(
          await db.execute(sql`
            SELECT ${BASE_COLUMNS}
              FROM pipeline_runs r LEFT JOIN issues i ON i.id = r.issue_id
             WHERE ${RUN_SCOPE_SQL} AND r.id::text IN (${inList(some)})
             ORDER BY r.started_at DESC, r.id`),
        ),
      (r) => r.id,
    )
  ).filter((r) => r.project_id === projectId);
  const { ctx } = await contextFor(projectId, viewer);
  const byId = new Map((await standingsOf(projectId, base, ctx)).map((run) => [run.id, run]));
  return latest.flatMap((l) => {
    const run = byId.get(l.run_id);
    return run ? [{ issueId: l.issue_id, run }] : [];
  });
}

export async function readRunStanding(
  projectId: string,
  runId: string,
  viewer: RunViewer | null,
): Promise<RunStandingDetail | null> {
  // A box names its run by its own id (the declaration), core by the pipeline run's: both resolve.
  const [one] = await baseRuns(
    projectId,
    sql`(r.id = ${runId}::uuid OR r.metadata ->> 'boxRunId' = ${runId})`,
    1,
    0,
  );
  if (!one) return null;
  const { ctx } = await contextFor(projectId, viewer);
  const [run] = await standingsOf(projectId, [one], ctx);
  if (!run) return null;
  let attempts: RunAttemptRow[] = [];
  if (run.attempt.source === 'runs') {
    const of = run.attempt.of;
    const seq = Number.parseInt(of.replace(/^[A-Za-z]+-/, ''), 10);
    const siblings = await baseRuns(
      projectId,
      sql`(i.iss_seq = ${seq} OR r.metadata -> 'runGroup' ->> 0 = ${canonicalIssueKey(seq)})`,
      200,
      0,
    );
    const standings = await standingsOf(projectId, siblings, ctx);
    attempts = standings
      .filter((s) => s.attempt.source === 'runs' && s.attempt.of === of)
      .map((s) => ({
        id: s.id,
        n: s.attempt.source === 'runs' ? s.attempt.n : 0,
        state: s.state,
        startedAt: s.startedAt,
        finishedAt: s.finishedAt,
      }))
      .sort((a, b) => b.n - a.n);
  }
  const { events, hasMore } = await eventsOf(run);
  const writes = await readRunWrites({
    projectId,
    runId: run.id,
    issueSeqs: run.issues.flatMap((key) => {
      const seq = Number.parseInt(key.replace(/^[A-Za-z]+-/, ''), 10);
      return Number.isFinite(seq) ? [seq] : [];
    }),
    from: new Date(run.startedAt),
    to: run.finishedAt ? new Date(run.finishedAt) : ctx.now,
  });
  // writes lead the answer (ISS-2364): a judge reading the head of a long standing never sees what sits below the run
  return {
    generatedAt: ctx.now.toISOString(),
    writes,
    run,
    given: givenOf(one.metadata),
    attempts,
    events,
    eventsHasMore: hasMore,
  };
}

/** What the run was given at its open (`devices/dispatch-given.ts`); null for a run opened before. */
function givenOf(metadata: unknown): RunGiven | null {
  const m = metadata && typeof metadata === 'object' ? (metadata as Record<string, unknown>) : {};
  const given = m[RUN_GIVEN_METADATA_KEY];
  return given && typeof given === 'object' && !Array.isArray(given) ? (given as RunGiven) : null;
}

/** What the run read model says `runId` waits on now; null when the project holds no such run. */
export async function runWaitingOf(
  projectId: string,
  runId: string,
): Promise<RunStanding['waitingOn'] | null> {
  // A box names its run by its own id (the declaration), core by the pipeline run's: both resolve.
  const [one] = await baseRuns(
    projectId,
    sql`(r.id = ${runId}::uuid OR r.metadata ->> 'boxRunId' = ${runId})`,
    1,
    0,
  );
  if (!one) return null;
  const { ctx } = await contextFor(projectId, null);
  const [run] = await standingsOf(projectId, [one], ctx);
  return run?.waitingOn ?? null;
}
