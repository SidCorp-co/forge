import {
  STEWARD_ACT_RUNTIME,
  STEWARD_ACTS,
  STEWARD_DEBOUNCE_MS,
  STEWARD_START_WITHIN_MS,
  STEWARD_TRIGGER_ACT,
  type StandingSubject,
  type StewardAct,
  type StewardFailureKind,
  type StewardLiveSkipReason,
  type StewardTrigger,
} from '@forge/contracts/steward';
import { and, eq, gt, gte, inArray, sql } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { rowsOf } from '../db/raw-sql.js';
import { type StewardRunEvent, stewardRuns } from '../db/schema-steward-runs.js';
import { sqlTimestamp } from '../db/sql-timestamp.js';
import { lockXact } from '../lib/advisory-lock.js';
import { NOT_AN_END_DOORS } from './acts-store.js';

export type RunRow = typeof stewardRuns.$inferSelect;

export const LIVE_RUN_STATES = ['queued', 'running'] as const;

export function orderedActs(acts: Iterable<StewardAct>): StewardAct[] {
  const held = new Set(acts);
  return STEWARD_ACTS.filter((a) => held.has(a));
}

function withEvent(events: readonly StewardRunEvent[], event: StewardRunEvent): StewardRunEvent[] {
  return events.some((e) => e.outboxId === event.outboxId) ? [...events] : [...events, event];
}

export interface TriggerIn {
  projectId: string;
  subject: StandingSubject;
  trigger: StewardTrigger;
  outboxId: string;
  at: Date;
  basis?: string | null;
}

export type Folded = { runId: string; into: 'new' | 'queued' | 'follow_up' };

// A handoff whose act is a runner job also owes the item's note, so its run starts within the bound while the project's one steward job is taken.
export function triggerActs(trigger: StewardTrigger): StewardAct[] {
  const act = STEWARD_TRIGGER_ACT[trigger];
  return STEWARD_ACT_RUNTIME[act] === 'runner_job' && !isSweepTrigger(trigger)
    ? orderedActs(['note', act])
    : [act];
}

const dueOf = (t: TriggerIn): Date => new Date(t.at.getTime() + STEWARD_DEBOUNCE_MS);

export async function foldTrigger(tx: Tx, t: TriggerIn): Promise<Folded> {
  await lockXact(tx, 'stewardRun', `${t.subject.kind}:${t.subject.id}`);
  const acts = triggerActs(t.trigger);
  const event: StewardRunEvent = {
    trigger: t.trigger,
    outboxId: t.outboxId,
    at: t.at.toISOString(),
  };
  const [live] = await tx
    .select()
    .from(stewardRuns)
    .where(
      and(
        eq(stewardRuns.subjectKind, t.subject.kind),
        eq(stewardRuns.subjectId, t.subject.id),
        inArray(stewardRuns.state, [...LIVE_RUN_STATES]),
      ),
    )
    .limit(1);
  if (!live) {
    const [row] = await tx
      .insert(stewardRuns)
      .values({
        projectId: t.projectId,
        subjectKind: t.subject.kind,
        subjectId: t.subject.id,
        subjectKey: t.subject.key,
        trigger: t.trigger,
        events: [event],
        actsToRun: acts,
        basis: t.basis ?? null,
        notBefore: dueOf(t),
      })
      .returning({ id: stewardRuns.id });
    if (!row) throw new Error('steward: the run insert returned no row');
    return { runId: row.id, into: 'new' };
  }
  if (live.state === 'queued') {
    // A handoff folded into a sweep's run makes it a handoff run, due on the handoff's own clock, so it is claimed ahead of the sweep's backlog.
    const handoff = isSweepTrigger(live.trigger) && !isSweepTrigger(t.trigger);
    const due = dueOf(t);
    await tx
      .update(stewardRuns)
      .set({
        actsToRun: orderedActs([...live.actsToRun, ...acts]),
        events: withEvent(live.events, event),
        basis: t.basis ?? live.basis,
        ...(handoff
          ? { trigger: t.trigger, notBefore: due < live.notBefore ? due : live.notBefore }
          : {}),
      })
      .where(eq(stewardRuns.id, live.id));
    return { runId: live.id, into: 'queued' };
  }
  await tx
    .update(stewardRuns)
    .set({
      followUp: orderedActs([...live.followUp, ...acts]),
      followUpEvents: withEvent(live.followUpEvents, event),
    })
    .where(eq(stewardRuns.id, live.id));
  return { runId: live.id, into: 'follow_up' };
}

export const RUNNER_ACTS = STEWARD_ACTS.filter((a) => STEWARD_ACT_RUNTIME[a] === 'runner_job');

// Triggers a standing read raises (the sweep's backlog) wait behind every handoff event's run.
export const STANDING_TRIGGERS: readonly StewardTrigger[] = ['standing.stuck', 'standing.changed'];

export const isSweepTrigger = (trigger: string): boolean =>
  STANDING_TRIGGERS.includes(trigger as StewardTrigger);

export const JOB_WAIT_ALLOWANCE_MS: Readonly<Partial<Record<StewardAct, number>>> = {
  triage_draft: STEWARD_START_WITHIN_MS,
  release_followthrough: 60 * 60_000,
};

function jobDue(alias: string) {
  const r = sql.raw(alias);
  const allowances = RUNNER_ACTS.map((act) => {
    const ms = JOB_WAIT_ALLOWANCE_MS[act];
    if (ms === undefined) throw new Error(`steward: the runner act ${act} has no wait allowance`);
    return sql.raw(
      `CASE WHEN '${act}' = ANY(${alias}.acts_to_run) THEN interval '${ms} milliseconds' END`,
    );
  });
  return sql`(coalesce((SELECT min((e ->> 'at')::timestamptz) FROM jsonb_array_elements(${r}.events) e),
                       ${r}.queued_at)
              + coalesce(LEAST(${sql.join(allowances, sql`, `)}), interval '0'))`;
}

export async function claimDueRuns(now: Date, limit: number): Promise<RunRow[]> {
  if (limit <= 0) return [];
  const standing = sql.raw(`ARRAY[${STANDING_TRIGGERS.map((t) => `'${t}'`).join(', ')}]::text[]`);
  const runnerActs = sql.raw(`ARRAY[${RUNNER_ACTS.map((a) => `'${a}'`).join(', ')}]::text[]`);
  const rows = (await db.execute(sql`
    WITH picked AS MATERIALIZED (
      SELECT r.id FROM steward_runs r
       WHERE r.state = 'queued' AND r.not_before <= ${sqlTimestamp(now)}
       ORDER BY (r.trigger = ANY(${standing})), (r.acts_to_run <@ ${runnerActs}),
                CASE WHEN r.acts_to_run <@ ${runnerActs} THEN ${jobDue('r')} END, r.not_before,
                r.queued_at
       LIMIT ${limit}
       FOR UPDATE SKIP LOCKED)
    UPDATE steward_runs s SET state = 'running', started_at = NULL
      FROM picked WHERE s.id = picked.id AND s.state = 'queued'
    RETURNING s.id, ${jobDue('s')}::text AS due
  `)) as unknown as { id: string; due: string }[];
  if (rows.length === 0) return [];
  const claimed = await db
    .select()
    .from(stewardRuns)
    .where(
      inArray(
        stewardRuns.id,
        rows.map((r) => r.id),
      ),
    );
  // In the claim's own order, so a caller with fewer slots than runs takes the handoffs first.
  const dueOf = new Map(rows.map((r) => [r.id, new Date(r.due).getTime()]));
  const jobOnly = (r: RunRow) => r.actsToRun.every((a) => RUNNER_ACTS.includes(a));
  const rank = (r: RunRow) =>
    (STANDING_TRIGGERS.includes(r.trigger as StewardTrigger) ? 2 : 0) + (jobOnly(r) ? 1 : 0);
  const key = (r: RunRow) => (jobOnly(r) ? (dueOf.get(r.id) ?? 0) : 0);
  return claimed.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      key(a) - key(b) ||
      a.notBefore.getTime() - b.notBefore.getTime() ||
      a.queuedAt.getTime() - b.queuedAt.getTime(),
  );
}

export async function nextInJobLine(
  projectId: string,
  now = new Date(),
): Promise<{ id: string; state: string } | null> {
  const runnerActs = sql.raw(`ARRAY[${RUNNER_ACTS.map((a) => `'${a}'`).join(', ')}]::text[]`);
  const orphaned = sqlTimestamp(new Date(now.getTime() - ORPHANED_AFTER_MS));
  const [head] = rowsOf<{ id: string; state: string }>(
    await db.execute(sql`
      SELECT r.id::text AS id, r.state FROM steward_runs r
       WHERE r.project_id = ${projectId} AND r.job_id IS NULL AND r.acts_to_run && ${runnerActs}
         AND (r.state = 'queued'
           OR (r.state = 'running' AND COALESCE(r.started_at, r.not_before) >= ${orphaned}))
       ORDER BY ${jobDue('r')}, r.queued_at, r.id
       LIMIT 1`),
  );
  return head ?? null;
}

export async function callToFront(runId: string, now = new Date()): Promise<void> {
  await db
    .update(stewardRuns)
    .set({ notBefore: sql`least(${stewardRuns.notBefore}, ${sqlTimestamp(now)})` })
    .where(and(eq(stewardRuns.id, runId), eq(stewardRuns.state, 'queued')));
}

export async function carryActs(runId: string, acts: readonly StewardAct[]): Promise<void> {
  await db.transaction(async (tx) => {
    const [run] = await tx.select().from(stewardRuns).where(eq(stewardRuns.id, runId)).limit(1);
    if (!run) throw new Error(`steward: run ${runId} is gone`);
    await lockXact(tx, 'stewardRun', `${run.subjectKind}:${run.subjectId}`);
    const events = [...run.events, ...run.followUpEvents].filter(
      (e, i, all) => all.findIndex((o) => o.outboxId === e.outboxId) === i,
    );
    await tx
      .update(stewardRuns)
      .set({
        actsToRun: run.actsToRun.filter((a) => !acts.includes(a)),
        followUp: orderedActs([...acts, ...run.followUp]),
        followUpEvents: events,
      })
      .where(and(eq(stewardRuns.id, runId), eq(stewardRuns.state, 'running')));
  });
}

export async function markStarted(runId: string, at = new Date(), tx?: Tx): Promise<void> {
  await (tx ?? db)
    .update(stewardRuns)
    .set({ startedAt: at })
    .where(and(eq(stewardRuns.id, runId), eq(stewardRuns.state, 'running')));
}

export type RunEnd =
  | { state: 'done' }
  | { state: 'failed'; failure: string; kind: StewardFailureKind }
  | { state: 'skipped'; reason: StewardLiveSkipReason };

// Triggers that arrived while it ran already waited out their debounce, so the next run is due now.
export async function endRun(
  runId: string,
  end: RunEnd,
  now = new Date(),
  opts: { followUpNotBefore?: Date | null } = {},
): Promise<string | null> {
  return db.transaction(async (tx) => {
    const [run] = await tx.select().from(stewardRuns).where(eq(stewardRuns.id, runId)).limit(1);
    if (!run) throw new Error(`steward: run ${runId} is gone`);
    await lockXact(tx, 'stewardRun', `${run.subjectKind}:${run.subjectId}`);
    const [ended] = await tx
      .update(stewardRuns)
      .set({
        state: end.state,
        endedAt: now,
        skipReason: end.state === 'skipped' ? end.reason : null,
        failure: end.state === 'failed' ? end.failure : null,
        failureKind: end.state === 'failed' ? end.kind : null,
      })
      .where(and(eq(stewardRuns.id, runId), inArray(stewardRuns.state, [...LIVE_RUN_STATES])))
      .returning();
    if (!ended || ended.followUp.length === 0) return null;
    const first = ended.followUpEvents[0];
    const arrived = ended.followUpEvents.some(
      (e) => !ended.events.some((o) => o.outboxId === e.outboxId),
    );
    const due = opts.followUpNotBefore && !arrived ? opts.followUpNotBefore : now;
    const [next] = await tx
      .insert(stewardRuns)
      .values({
        projectId: ended.projectId,
        subjectKind: ended.subjectKind,
        subjectId: ended.subjectId,
        subjectKey: ended.subjectKey,
        trigger: first?.trigger ?? ended.trigger,
        events: ended.followUpEvents,
        actsToRun: ended.followUp,
        notBefore: due,
      })
      .returning({ id: stewardRuns.id });
    return next?.id ?? null;
  });
}

export async function requeueRun(runId: string, delayMs: number): Promise<void> {
  await db
    .update(stewardRuns)
    .set({ state: 'queued', startedAt: null, notBefore: new Date(Date.now() + delayMs) })
    .where(and(eq(stewardRuns.id, runId), eq(stewardRuns.state, 'running')));
}

export async function stampRun(
  runId: string,
  set: Partial<Pick<RunRow, 'basis' | 'jobId' | 'turnId' | 'actsToRun'>> & { addTurns?: number },
): Promise<void> {
  const { addTurns, ...rest } = set;
  await db
    .update(stewardRuns)
    .set({ ...rest, ...(addTurns ? { turns: sql`${stewardRuns.turns} + ${addTurns}` } : {}) })
    .where(eq(stewardRuns.id, runId));
}

export async function runOfProject(projectId: string, runId: string): Promise<RunRow | null> {
  const [row] = await db
    .select()
    .from(stewardRuns)
    .where(and(eq(stewardRuns.projectId, projectId), eq(stewardRuns.id, runId)))
    .limit(1);
  return row ?? null;
}

export async function runOfJob(jobId: string): Promise<RunRow | null> {
  const [row] = await db
    .select()
    .from(stewardRuns)
    .where(and(eq(stewardRuns.jobId, jobId), eq(stewardRuns.state, 'running')))
    .limit(1);
  return row ?? null;
}

// A run skipped for the steward being off never acted, so it does not count.
export async function ranOnBasis(
  subject: StandingSubject,
  act: StewardAct,
  basis: string,
  opts: { queuedAfter?: Date } = {},
): Promise<boolean> {
  const notAnEnd = sql.join(
    NOT_AN_END_DOORS.map((p) => sql`a.door NOT LIKE ${p}`),
    sql` AND `,
  );
  const ended =
    act === 'stuck_diagnosis'
      ? sql`EXISTS (SELECT 1 FROM steward_acts a WHERE a.run_id = ${stewardRuns.id} AND ${notAnEnd})`
      : sql`true`;
  const [row] = await db
    .select({ id: stewardRuns.id })
    .from(stewardRuns)
    .where(
      and(
        eq(stewardRuns.subjectKind, subject.kind),
        eq(stewardRuns.subjectId, subject.id),
        eq(stewardRuns.basis, basis),
        sql`${act} = ANY(${stewardRuns.actsToRun})`,
        opts.queuedAfter ? gt(stewardRuns.queuedAt, opts.queuedAfter) : undefined,
        sql`(${stewardRuns.state} IN ('queued', 'running') OR (${stewardRuns.state} = 'skipped' AND ${stewardRuns.skipReason} = 'subject_ended') OR (${stewardRuns.state} = 'done' AND ${ended}) OR (${stewardRuns.state} = 'failed' AND ((${stewardRuns.failureKind} = 'refused' AND ${ended}) OR ${stewardRuns.endedAt} > now() - interval '1 hour')))`,
      ),
    )
    .limit(1);
  return row !== undefined;
}

export const REPEATED_CODE = 'STEWARD_ACT_REPEATED';

export async function repeatsOnBasis(
  subject: { kind: string; id: string },
  act: StewardAct,
  basis: string,
): Promise<number> {
  const [row] = rowsOf<{ n: number }>(
    await db.execute(sql`
      SELECT count(*)::int AS n FROM steward_runs r
       WHERE r.subject_kind = ${subject.kind} AND r.subject_id = ${subject.id}
         AND r.basis = ${basis} AND ${act} = ANY(r.acts_to_run)
         AND r.state IN ('done', 'failed')
         AND coalesce(r.failure, '') NOT LIKE ${`${REPEATED_CODE}%`}
         AND r.ended_at > coalesce((
           SELECT max(o.ended_at) FROM steward_runs o
            WHERE o.subject_kind = ${subject.kind} AND o.subject_id = ${subject.id}
              AND o.basis IS NOT NULL AND o.basis <> ${basis}
              AND o.state IN ('done', 'failed')), '-infinity'::timestamptz)`),
  );
  return row?.n ?? 0;
}

export async function diagnosesOnBasis(
  subject: StandingSubject,
  basis: string,
  since: Date,
  opts: { finished?: boolean } = {},
): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(stewardRuns)
    .where(
      and(
        eq(stewardRuns.subjectKind, subject.kind),
        eq(stewardRuns.subjectId, subject.id),
        eq(stewardRuns.basis, basis),
        sql`'stuck_diagnosis' = ANY(${stewardRuns.actsToRun})`,
        opts.finished
          ? sql`(${stewardRuns.state} = 'done' OR (${stewardRuns.state} = 'failed' AND ${stewardRuns.failureKind} = 'refused'))`
          : inArray(stewardRuns.state, ['done', 'failed']),
        gte(stewardRuns.endedAt, since),
      ),
    );
  return row?.n ?? 0;
}

export async function runsOfSubject(projectId: string, key: string, limit = 50): Promise<RunRow[]> {
  return db
    .select()
    .from(stewardRuns)
    .where(and(eq(stewardRuns.projectId, projectId), eq(stewardRuns.subjectKey, key)))
    .orderBy(sql`${stewardRuns.queuedAt} DESC`)
    .limit(limit);
}

// Past this with no job, a `running` run reads as orphaned by a process that ended.
const ORPHANED_AFTER_MS = 15 * 60_000;

// A cancelled job sends no event, and a gateway run's process may have died: nothing else ends these.
export async function runsToSettle(
  now: Date,
): Promise<{ run: RunRow; jobStatus: string | null }[]> {
  const rows = (await db.execute(sql`
    SELECT r.id, j.status AS job_status FROM steward_runs r
      LEFT JOIN jobs j ON j.id = r.job_id
     WHERE r.state = 'running'
       AND ((r.job_id IS NOT NULL AND j.status IN ('done', 'failed', 'cancelled'))
         OR (r.job_id IS NULL AND COALESCE(r.started_at, r.not_before) < ${sqlTimestamp(new Date(now.getTime() - ORPHANED_AFTER_MS))}))
     LIMIT 100
  `)) as unknown as { id: string; job_status: string | null }[];
  if (rows.length === 0) return [];
  const runs = await db
    .select()
    .from(stewardRuns)
    .where(
      inArray(
        stewardRuns.id,
        rows.map((r) => r.id),
      ),
    );
  const statusOf = new Map(rows.map((r) => [r.id, r.job_status]));
  return runs.map((run) => ({ run, jobStatus: statusOf.get(run.id) ?? null }));
}
