/**
 * The liveness probe and the ops health read, apart from the routes that serve
 * them (`health/routes.ts`).
 */

import { inArray, sql } from 'drizzle-orm';
import pkg from '../../package.json' with { type: 'json' };
import { db } from '../db/client.js';
import { type EmbeddingDimVerdict, embeddingDimStatus } from '../db/embedding-dim-check.js';
import { agentSessions, projects, runners } from '../db/schema.js';
import { type RecallVerdict, recallCheckStatus } from '../find/recall-check.js';
import { countInFlightByRunner } from '../jobs/index.js';
import { embeddingsRefusal } from '../lib/embeddings-status.js';
import { env } from '../lib/env.js';
import { reembedWindowStatus } from '../lib/reembed-status.js';
import { isWsListening } from '../lib/ws-listening.js';
import { isBossStarted } from '../queue/boss.js';

type LivenessSnapshot = {
  ok: boolean;
  dbOk: boolean;
  queueOk: boolean;
  wsOk: boolean;
};

/** Can the process reach its database, its queue, and its websocket listener? */
export async function readLiveness(): Promise<LivenessSnapshot> {
  let dbOk = false;
  try {
    await db.execute(sql`select 1`);
    dbOk = true;
  } catch {
    dbOk = false;
  }

  const queueOk = isBossStarted();
  const wsOk = isWsListening();
  return { ok: dbOk && queueOk && wsOk, dbOk, queueOk, wsOk };
}

/**
 * Whether the embeddings provider answers the configured model (ISS-1548) and the stored vectors
 * are at its dimension (`reembedding`, ISS-1988, with the job's progress and the rows it skipped,
 * each by table, id and reason). A refused model names itself and the refusal here; it does not flip the liveness probe, which a deploy reads and a
 * restart would not mend.
 */
export function readEmbeddingsHealth(): {
  status: 'ok' | 'unavailable' | 'not_configured' | 'reembedding';
  model: string;
  refusal?: string;
  since?: string;
  reembed?: NonNullable<ReturnType<typeof reembedWindowStatus>>;
  dimCheck: EmbeddingDimVerdict | null;
  recallCheck: RecallVerdict | null;
} {
  const checks = { dimCheck: embeddingDimStatus(), recallCheck: recallCheckStatus() };
  // while stored vectors are at the old dimension the embeddings are not ok, whatever the model
  // answers: searches run keyword-only and writes store no vector (`lib/reembed-status.ts`)
  const reembed = reembedWindowStatus();
  if (reembed) return { status: 'reembedding', model: reembed.model, reembed, ...checks };
  const refused = embeddingsRefusal();
  if (refused) {
    return {
      status: 'unavailable',
      model: refused.model,
      refusal: refused.refusal,
      since: refused.at,
      ...checks,
    };
  }
  return {
    status: env.EMBEDDINGS_BASE_URL ? 'ok' : 'not_configured',
    model: env.EMBEDDINGS_MODEL,
    ...checks,
  };
}

type OpsRunner = {
  id: string;
  name: string | null;
  projectId: string;
  status: string;
  lastSeenAt: Date | null;
  inFlightCount: number;
};

type OpsStuckJob = {
  jobId: string;
  type: string;
  runnerId: string | null;
  dispatchedAt: string | null;
  ageSeconds: number;
};

const OPS_ROW_CAP = 50;

/**
 * The ops snapshot, scoped to the projects the caller can see.
 *
 * Every leg is guarded on `dbOk`: a snapshot whose whole purpose is to report
 * that the database is unreachable must not itself die trying to query it.
 */
export async function readOpsHealth(visibleProjectIds: string[], staleJobThresholdSeconds: number) {
  const { dbOk } = await readLiveness();
  const [runnersOut, projectsOut, stuckJobs] =
    dbOk && visibleProjectIds.length > 0
      ? await Promise.all([
          readOpsRunners(visibleProjectIds),
          readOpsProjects(visibleProjectIds),
          readStuckJobs(visibleProjectIds, staleJobThresholdSeconds),
        ])
      : [[], [], []];
  return {
    version: pkg.version,
    uptimeSeconds: Math.floor(process.uptime()),
    db: dbOk ? 'ok' : 'down',
    queue: isBossStarted() ? 'ok' : 'down',
    ws: isWsListening() ? 'ok' : 'down',
    embeddings: readEmbeddingsHealth(),
    runners: runnersOut,
    projects: projectsOut,
    stuckJobs,
    staleJobThresholdSeconds,
  };
}

async function readOpsRunners(projectIds: string[]): Promise<OpsRunner[]> {
  const rows = await db
    .select({
      id: runners.id,
      name: runners.name,
      projectId: runners.projectId,
      status: runners.status,
      lastSeenAt: runners.lastSeenAt,
    })
    .from(runners)
    .where(inArray(runners.projectId, projectIds));
  const inFlight = await countInFlightByRunner(rows.map((r) => r.id));
  return rows.map((r) => ({ ...r, inFlightCount: inFlight.get(r.id) ?? 0 }));
}

async function readOpsProjects(projectIds: string[]) {
  const rows = await db
    .select({
      id: projects.id,
      slug: projects.slug,
      n: sql<number>`count(${agentSessions.id})::int`,
    })
    .from(projects)
    .leftJoin(
      agentSessions,
      sql`${agentSessions.projectId} = ${projects.id} AND ${agentSessions.status} IN ('queued','running')`,
    )
    .where(inArray(projects.id, projectIds))
    .groupBy(projects.id, projects.slug)
    .orderBy(sql`count(${agentSessions.id}) DESC`)
    .limit(OPS_ROW_CAP);
  return rows.map((r) => ({ id: r.id, slug: r.slug, activeJobCount: Number(r.n ?? 0) }));
}

async function readStuckJobs(projectIds: string[], staleSeconds: number): Promise<OpsStuckJob[]> {
  const rows = await db.execute<{
    id: string;
    type: string;
    runner_id: string | null;
    dispatched_at: string | null;
    age_seconds: string | number | null;
  }>(sql`
    SELECT id, type, runner_id, dispatched_at,
           EXTRACT(EPOCH FROM (now() - dispatched_at))::int AS age_seconds
    FROM jobs
    WHERE status = 'dispatched'
      AND dispatched_at IS NOT NULL
      AND dispatched_at < now() - (${staleSeconds}::int * interval '1 second')
      AND project_id IN (${sql.join(
        projectIds.map((id) => sql`${id}`),
        sql`, `,
      )})
    ORDER BY dispatched_at ASC
    LIMIT ${OPS_ROW_CAP}
  `);
  return rows.map((r) => ({
    jobId: r.id,
    type: r.type,
    runnerId: r.runner_id,
    dispatchedAt: r.dispatched_at,
    ageSeconds: Number(r.age_seconds ?? 0),
  }));
}
