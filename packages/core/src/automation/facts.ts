// The rows the automation read model derives from (ISS-114): schedules, their fires and what
// each fire produced counted by join (issues by schedule_run_id, notifications by the fire id,
// proposals through the fire's session)

import type { AutomationPerson, FireProducedItems } from '@forge/contracts/automation-standing';
import type { ScriptFiling, ScriptOpsCall, ScriptRead } from '@forge/contracts/script-sandbox';
import { and, asc, count, desc, eq, inArray, type SQL, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { onePerProject, rowsPerProject } from '../db/read-memo.js';
import {
  issues,
  notificationDeliveries,
  notificationDeliveryMembers,
  notifications,
  pipelineRuns,
  scheduleRuns,
  schedules,
} from '../db/schema.js';
import { activeIssuePrefix } from '../issues/issue-prefix-read.js';
import { formatIssueRef } from '../lib/issue-ref.js';
import { peopleOf, userNames } from '../lib/people.js';
import { type DeliveryRow, withTargets } from './notification-targets.js';
import type { FireFacts, ScheduleFacts, StewardAction } from './standing.js';

export async function scheduleFacts(
  projectId: string,
  scheduleId?: string,
): Promise<ScheduleFacts[]> {
  // a project's schedules alone are read for every project asked with it (ISS-1070 r6)
  const rows = scheduleId
    ? await scheduleRowsWhere(and(eq(schedules.projectId, projectId), eq(schedules.id, scheduleId)))
    : await rowsPerProject(
        'scheduleFacts',
        projectId,
        (ids) => scheduleRowsWhere(inArray(schedules.projectId, [...ids])),
        (r) => r.projectId,
      );
  const owners = await ownersOf(rows.map((r) => r.ownerId));
  return rows.map(({ ownerId, ...s }) => ({
    ...s,
    owner: ownerId ? (owners.get(ownerId) ?? null) : null,
  }));
}

const scheduleRowsWhere = (where: SQL | undefined) =>
  db
    .select({
      id: schedules.id,
      projectId: schedules.projectId,
      name: schedules.name,
      kind: schedules.kind,
      cron: schedules.cron,
      enabled: schedules.enabled,
      targetProjectSlug: schedules.targetProjectSlug,
      nextRunAt: schedules.nextRunAt,
      createdAt: schedules.createdAt,
      ownerId: schedules.ownerId,
    })
    .from(schedules)
    .where(where)
    .orderBy(asc(schedules.createdAt), asc(schedules.id));

/** Each owner by id with the name a person reads; an id whose account is gone reads as no owner. */
async function ownersOf(ids: readonly (string | null)[]): Promise<Map<string, AutomationPerson>> {
  const people = await peopleOf(ids);
  return new Map([...people].map(([id, p]) => [id, { id, name: p.name }]));
}

const lastFireColumns = {
  id: scheduleRuns.id,
  scheduleId: scheduleRuns.scheduleId,
  status: scheduleRuns.status,
  trigger: scheduleRuns.trigger,
  startedAt: scheduleRuns.startedAt,
  finishedAt: scheduleRuns.finishedAt,
  reason: scheduleRuns.reason,
  refusal: scheduleRuns.refusal,
  sessionId: scheduleRuns.sessionId,
};

const fireColumns = {
  ...lastFireColumns,
  scheduleName: schedules.name,
  error: scheduleRuns.error,
  disposition: scheduleRuns.disposition,
  pipelineRunId: scheduleRuns.pipelineRunId,
  output: scheduleRuns.output,
  runAsId: scheduleRuns.runAs,
  reads: scheduleRuns.reads,
  opsCalls: scheduleRuns.opsCalls,
  filings: scheduleRuns.filings,
  stateAfter: scheduleRuns.stateAfter,
  record: scheduleRuns.runRecord,
  recordFlaggedAt: scheduleRuns.recordFlaggedAt,
  issues: sql<number>`(SELECT count(*)::int FROM issues i WHERE i.schedule_run_id = ${scheduleRuns.id} AND i.project_id = ${scheduleRuns.projectId})`,
  notifications: sql<number>`(SELECT count(*)::int FROM notifications n WHERE n.schedule_run_id = ${scheduleRuns.id})`,
  // the steward run report of the session the fire ran, read with the fire: read on its own, each
  // project whose fires ran a session sent one statement a person's attention (ISS-1070 r20)
  stewardReport: sql<unknown>`(SELECT s.metadata -> 'stewardReport' FROM agent_sessions s WHERE s.id = ${scheduleRuns.sessionId})`,
};

/** A fire with its output and the actions its session's steward report names, null where it ran none. */
export type FireRow = FireFacts & { output: string | null; stewardActions: StewardAction[] | null };

interface FireScope {
  projectId: string;
  scheduleId?: string;
  fireId?: string;
  limit: number;
}

export async function fireFacts(scope: FireScope): Promise<{ fires: FireRow[]; total: number }> {
  const { rows, total } =
    scope.scheduleId || scope.fireId ? await firesWhere(scope) : await latestFiresOf(scope);
  const names = await ownersOf(rows.map((r) => r.runAsId));
  return {
    fires: rows.map(
      ({
        scheduleId,
        runAsId,
        reads,
        opsCalls,
        filings,
        stateAfter,
        stewardReport,
        recordFlaggedAt,
        projectId: _p,
        ...f
      }) => ({
        ...f,
        stewardActions: stewardActionsOf(stewardReport),
        scheduleId,
        runAs: runAsId ? (names.get(runAsId) ?? { id: runAsId, name: null }) : null,
        reads: reads as ScriptRead[] | null,
        opsCalls: opsCalls as ScriptOpsCall[] | null,
        filings: filings as ScriptFiling[] | null,
        stateAfter: stateAfter as Record<string, unknown> | null,
        recordMissing: f.record === null && recordFlaggedAt !== null,
        issues: Number(f.issues),
        notifications: Number(f.notifications),
      }),
    ),
    total,
  };
}

const firesQuery = (where: SQL | undefined) =>
  db
    .select({ ...fireColumns, projectId: scheduleRuns.projectId })
    .from(scheduleRuns)
    .innerJoin(schedules, eq(schedules.id, scheduleRuns.scheduleId))
    .where(where)
    .orderBy(desc(scheduleRuns.createdAt), desc(scheduleRuns.id));

type FireQueryRow = Awaited<ReturnType<typeof firesQuery>>[number];

async function firesWhere(scope: FireScope) {
  const where: SQL[] = [eq(scheduleRuns.projectId, scope.projectId)];
  if (scope.scheduleId) where.push(eq(scheduleRuns.scheduleId, scope.scheduleId));
  if (scope.fireId) where.push(eq(scheduleRuns.id, scope.fireId));
  const [rows, [tally]] = await Promise.all([
    firesQuery(and(...where)).limit(scope.limit),
    db
      .select({ n: count() })
      .from(scheduleRuns)
      .where(and(...where)),
  ]);
  return { rows, total: Number(tally?.n ?? 0) };
}

/**
 * A project's newest `limit` fires and how many it has, read for every project asked with it in one
 * statement each (ISS-1070 r6): the newest of each project ranked inside it, as its own read ranks.
 */
async function latestFiresOf(scope: FireScope) {
  const [rows, total] = await Promise.all([
    rowsPerProject(
      `latestFires:${scope.limit}`,
      scope.projectId,
      (ids) => {
        const newest = sql`${scheduleRuns.id} IN (
          SELECT id FROM (
            SELECT id, row_number() OVER (
                     PARTITION BY project_id ORDER BY created_at DESC, id DESC) AS rank
              FROM schedule_runs WHERE project_id IN (${sql.join(
                ids.map((id) => sql`${id}::uuid`),
                sql`, `,
              )})
          ) ranked WHERE rank <= ${scope.limit})`;
        return firesQuery(and(inArray(scheduleRuns.projectId, [...ids]), newest));
      },
      (r: FireQueryRow) => r.projectId,
    ),
    onePerProject('fireCounts', scope.projectId, async (ids) => {
      const tallies = await db
        .select({ projectId: scheduleRuns.projectId, n: count() })
        .from(scheduleRuns)
        .where(inArray(scheduleRuns.projectId, [...ids]))
        .groupBy(scheduleRuns.projectId);
      return new Map(tallies.map((t) => [t.projectId, Number(t.n)]));
    }),
  ]);
  return { rows, total: total ?? 0 };
}

function stewardActionsOf(report: unknown): StewardAction[] | null {
  const actions = (report as { actions?: unknown } | null)?.actions;
  if (!Array.isArray(actions)) return null;
  return actions.flatMap((a) => {
    const x = a as Record<string, unknown> | null;
    return x && typeof x.skill === 'string' && typeof x.kind === 'string'
      ? [{ skill: x.skill, kind: x.kind, summary: typeof x.summary === 'string' ? x.summary : '' }]
      : [];
  });
}

async function issueKeys(
  projectId: string,
  ids: readonly string[],
): Promise<Map<string, { id: string; key: string; title: string; status: string }>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({
      id: issues.id,
      projectId: issues.projectId,
      seq: issues.issSeq,
      title: issues.title,
      status: issues.status,
    })
    .from(issues)
    .where(and(eq(issues.projectId, projectId), inArray(issues.id, [...ids])));
  const prefixes = new Map<string, string | null>();
  for (const projectId of new Set(rows.map((r) => r.projectId))) {
    prefixes.set(projectId, await activeIssuePrefix(projectId));
  }
  return new Map(
    rows.map((r) => [
      r.id,
      {
        id: r.id,
        key: formatIssueRef(prefixes.get(r.projectId) ?? null, r.seq),
        title: r.title,
        status: r.status,
      },
    ]),
  );
}

/** What one fire produced inside the project read, item by item, each joined to the fire as its count is. */
export async function producedItems(
  projectId: string,
  fire: FireRow,
  proposals: FireProducedItems['proposals'],
): Promise<FireProducedItems> {
  const [issueRows, notes, run] = await Promise.all([
    db
      .select({ id: issues.id })
      .from(issues)
      .where(and(eq(issues.scheduleRunId, fire.id), eq(issues.projectId, projectId)))
      .orderBy(asc(issues.createdAt)),
    db
      .select({
        id: notifications.id,
        type: notifications.type,
        title: notifications.title,
        createdAt: notifications.createdAt,
        projectId: notifications.projectId,
      })
      .from(notifications)
      .where(eq(notifications.scheduleRunId, fire.id))
      .orderBy(asc(notifications.createdAt)),
    fire.sessionId === null && fire.pipelineRunId !== null
      ? db
          .select({ id: pipelineRuns.id, kind: pipelineRuns.kind, status: pipelineRuns.status })
          .from(pipelineRuns)
          .where(eq(pipelineRuns.id, fire.pipelineRunId))
      : Promise.resolve([]),
  ]);
  const keys = await issueKeys(
    projectId,
    issueRows.map((i) => i.id),
  );
  const deliveries: DeliveryRow[] =
    notes.length === 0
      ? []
      : await db
          .select({
            notificationId: notificationDeliveryMembers.notificationId,
            userId: notificationDeliveries.userId,
            channel: notificationDeliveries.channel,
            createdAt: notificationDeliveries.createdAt,
            readAt: notificationDeliveries.readAt,
          })
          .from(notificationDeliveryMembers)
          .innerJoin(
            notificationDeliveries,
            eq(notificationDeliveries.id, notificationDeliveryMembers.deliveryId),
          )
          .where(
            inArray(
              notificationDeliveryMembers.notificationId,
              notes.map((n) => n.id),
            ),
          );
  const names = await userNames(deliveries.map((d) => d.userId));
  return {
    proposals,
    issues: issueRows.flatMap((i) => {
      const k = keys.get(i.id);
      return k ? [k] : [];
    }),
    runs: run,
    notifications: withTargets(
      notes.map((n) => ({ ...n, createdAt: n.createdAt.toISOString() })),
      deliveries,
      names,
    ),
  };
}
