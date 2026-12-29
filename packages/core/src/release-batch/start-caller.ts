// A cut from inside the release already working its roster queues no second job (ISS-2352).

import { RELEASE_BUMPS } from '@forge/contracts/releases';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { type CallerSeat, fencedProjectIds } from '../credentials/pat-scope.js';
import { db } from '../db/client.js';
import { declaredRunOfCall } from '../devices/index.js';
import {
  type CreateReleaseBatchArgs,
  type CreateReleaseBatchResult,
  createReleaseBatch,
  type ReleaseWorkedBy,
} from './create.js';
import { requireReleaseActAs } from './cut-as.js';
import { RELEASE_GATE_STATUS } from './gate.js';
import { RECORDED_VERIFICATION } from './recorded.js';
import { rosterKey } from './version-rule.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type StartCaller =
  | { kind: 'none' }
  | { kind: 'declared'; workedBy: Extract<ReleaseWorkedBy, { kind: 'run' }>; seat: CallerSeat }
  | { kind: 'working'; answer: CreateReleaseBatchResult; seat?: CallerSeat };

interface RunRow {
  id: string;
  release_version: string | null;
  metadata: Record<string, unknown> | null;
}

const idsIn = (list: unknown): string[] =>
  Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];

function answerOf(run: RunRow, workedBy: ReleaseWorkedBy, jobId: string | null) {
  const metadata = run.metadata ?? {};
  const cut = (metadata.versionCut ?? {}) as { chose?: CreateReleaseBatchResult['versionChoice'] };
  const answer: CreateReleaseBatchResult = {
    runId: run.id,
    jobId,
    issueIds: idsIn(metadata.issueIds),
    gateStatus: RELEASE_GATE_STATUS,
    version: run.release_version ?? '',
    versionChoice: cut.chose ?? { step: 'reused', why: `release run ${run.id} already wears it` },
    workedBy,
    alreadyWorking: true,
    ownerDeadlineAt: null,
    verification: metadata.verification === 'merged' ? 'merged' : RECORDED_VERIFICATION,
  };
  return { kind: 'working' as const, answer };
}

async function jobRelease(
  projectId: string,
  jobId: string,
  roster: readonly string[],
): Promise<StartCaller> {
  if (!UUID.test(jobId)) return { kind: 'none' };
  const [run] = (await db.execute(sql`
    SELECT r.id, r.release_version, r.metadata
      FROM jobs j JOIN pipeline_runs r ON r.id = j.pipeline_run_id
     WHERE j.id = ${jobId} AND j.type = 'release_batch' AND j.project_id = ${projectId}
       AND r.status IN ('running', 'paused')
  `)) as unknown as RunRow[];
  if (!run || rosterKey(idsIn(run.metadata?.issueIds)) !== rosterKey(roster))
    return { kind: 'none' };
  return answerOf(run, { kind: 'job', jobId }, jobId);
}

async function declaredRelease(
  projectId: string,
  runId: string,
  roster: readonly string[],
): Promise<RunRow | null> {
  const rows = (await db.execute(sql`
    SELECT r.id, r.release_version, r.metadata
      FROM pipeline_runs r
     WHERE r.project_id = ${projectId} AND r.kind = 'system'
       AND r.status IN ('running', 'paused')
       AND r.metadata->>'source' = 'release-batch'
       AND r.metadata->'workedBy'->>'runId' = ${runId}
  `)) as unknown as RunRow[];
  return rows.find((r) => rosterKey(idsIn(r.metadata?.issueIds)) === rosterKey(roster)) ?? null;
}

export async function startCallerOf(
  headers: { job: string | undefined; run: string | undefined; deviceId: string | null },
  projectId: string,
  roster: readonly string[],
): Promise<StartCaller> {
  const job = headers.job?.trim();
  if (job) return jobRelease(projectId, job, roster);
  const asked = headers.run?.trim();
  if (!asked || !headers.deviceId) return { kind: 'none' };
  const declared = await declaredRunOfCall(
    { deviceId: headers.deviceId, boundProjectId: null, projectIds: fencedProjectIds() },
    asked,
  );
  if (declared.kind !== 'run' || declared.projectId !== projectId || declared.judges) {
    return { kind: 'none' };
  }
  const over = new Set(declared.issueIds.map((id) => id.toLowerCase()));
  if (roster.length === 0 || !roster.every((id) => over.has(id.toLowerCase()))) {
    return { kind: 'none' };
  }
  const workedBy = { kind: 'run' as const, runId: declared.runId, sessionId: declared.sessionId };
  const seat: CallerSeat = {
    kind: 'release-job',
    projectId,
    what: `run ${declared.runId}, declared over this roster to release it`,
  };
  const open = await declaredRelease(projectId, declared.runId, roster);
  if (open) return { ...answerOf(open, workedBy, null), seat };
  return { kind: 'declared', workedBy, seat };
}

export async function startBatch(
  cut: Omit<CreateReleaseBatchArgs, 'userId' | 'workedBy'>,
  by: { userId: string; agency: 'human' | 'agent'; headers: Parameters<typeof startCallerOf>[0] },
): Promise<{ status: 200 | 201; body: CreateReleaseBatchResult }> {
  const caller = await startCallerOf(by.headers, cut.projectId, cut.issueIds);
  const seat = caller.kind === 'none' ? undefined : caller.seat;
  await requireReleaseActAs(cut.projectId, by.userId, by.agency, 'cutting a release', seat);
  if (caller.kind === 'working') return { status: 200, body: caller.answer };
  const workedBy = caller.kind === 'declared' ? caller.workedBy : undefined;
  return { status: 201, body: await createReleaseBatch({ ...cut, userId: by.userId, workedBy }) };
}

export const bumpSchema = z.enum(RELEASE_BUMPS).optional();

export function refuseVersionWithBump(
  body: { version?: string | undefined; bump?: string | undefined },
  ctx: z.RefinementCtx,
) {
  if (body.version === undefined || body.bump === undefined) return;
  ctx.addIssue({
    code: 'custom',
    path: ['bump'],
    message: `send \`version\` or \`bump\`, not both: \`version\` names the number, \`bump\` the step to it (${RELEASE_BUMPS.join(' or ')}).`,
  });
}
