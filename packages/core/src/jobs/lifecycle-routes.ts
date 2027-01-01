import { REASON_LINE_MAX } from '@forge/contracts/comments';
import { OCCUPYING_JOB_STATUSES } from '@forge/contracts/job-machine';
import { Hono } from 'hono';
import { z } from 'zod';
import { currentPatScope } from '../credentials/pat-scope.js';
import { loadProjectAccess } from '../lib/authz.js';
import { type AuthVars, assertEmailVerified, requireAuth, restActor } from '../middleware/auth.js';
import { assertInstanceAdmin } from '../middleware/require-admin.js';
import { type DeviceVars, requireDevice } from '../middleware/require-device.js';
import { forbidden, notFound } from '../middleware/route-errors.js';
import { zValidator } from '../middleware/zod-validator.js';
import {
  holds,
  requireDeclared,
  requiresByRule,
  requiresOnResolved,
} from '../permissions/index.js';
import { cancelJob, settleConfirmedCancel } from './cancel-job.js';
import { type JobGateRow, readJobGate } from './job-queries.js';
import { jobsPorts } from './ports.js';
import { salvageSchema } from './prior-attempts.js';
import { refuseJob } from './refusals.js';
import { resumeHeldJob } from './resume-job.js';
import { retryStoppedJob } from './retry-asked.js';
import { failJobFromRunner } from './runner-finish.js';
import { ackJob, confirmJobKill } from './service.js';

const jobIdParamSchema = z.object({ id: z.uuid() });

const ackBodySchema = z
  .object({
    skillsRanWith: z.record(z.string(), z.string().max(128)).optional(),
  })
  .passthrough();

const failBodySchema = z
  .object({
    error: z.string().max(10_000),
    salvage: salvageSchema.optional(),
    /**
     * A queued job its box's prepares failed (ISS-1651): the master session they asked under, which
     * is what lets the box fail a job never dispatched to it.
     */
    prepare: z.object({ sessionId: z.uuid() }).strict().optional(),
  })
  .strict();

const cancelBodySchema = z
  .object({
    reason: z.string().max(REASON_LINE_MAX).optional(),
  })
  .strict();

const retryBodySchema = z
  .object({
    reason: z.string().trim().min(1).max(REASON_LINE_MAX),
  })
  .strict();

const killAckBodySchema = z
  .object({
    outcome: z.enum(['killed', 'not_found']),
  })
  .strict();

async function loadJob(jobId: string) {
  const row = await readJobGate(jobId);
  if (!row) throw notFound('job not found');
  return row;
}

/** A paired device reaches only the job dispatched to it. */
export function assertJobOnDevice(job: { deviceId: string | null }, deviceId: string): void {
  if (job.deviceId !== deviceId) throw forbidden('job is not dispatched to this device');
}

/** A person cancels a job holding project.write on its project, or as a Forge operator. */
export async function assertMayCancelJob(projectId: string, userId: string): Promise<void> {
  if (holds(await loadProjectAccess(projectId, userId), 'project.write')) return;
  await assertInstanceAdmin(userId);
}

export async function assertMayRetryJob(projectId: string, userId: string): Promise<void> {
  const seat = currentPatScope()?.seat;
  if (seat?.kind === 'master' && seat.projectId === projectId) return;
  const person = seat === undefined || seat.kind === 'person';
  if (person && holds(await loadProjectAccess(projectId, userId), 'project.admin')) return;
  throw refuseJob(
    'JOB_RETRY_FORBIDDEN',
    `a retry of a job of project ${projectId} is its placed master's, from its own pane, or a project admin's; this is ${seat ? seat.what : 'a person who does not hold project.admin there'}. Nothing was written.`,
  );
}

const ON_DEVICE = requiresByRule(
  'jobs/lifecycle-routes.ts:assertJobOnDevice',
  'a paired device, on the job dispatched to it alone',
);

const ON_DEVICE_OR_PREPARED = requiresByRule(
  'jobs/lifecycle-routes.ts:assertMayFail',
  "a paired device, on the job dispatched to it, or a queued job its live master session for the job's project could not prepare",
);

/**
 * Who may fail a job from a box: the box it was dispatched to, or, for a job still queued, the box
 * whose master session for its project could not prepare it (ISS-1651), naming that session. A
 * queued job failed without one is refused by name, never read as another box's.
 */
export async function assertMayFail(
  job: JobGateRow,
  deviceId: string,
  prepare: { sessionId: string } | undefined,
): Promise<void> {
  if (!prepare) {
    if (job.status === 'queued') {
      throw refuseJob(
        'INVALID_STATE',
        `job ${job.id} is queued, never dispatched: a box fails a job it could not prepare by naming the master session its prepares asked under, as \`prepare.sessionId\``,
      );
    }
    assertJobOnDevice(job, deviceId);
    if (!OCCUPYING_JOB_STATUSES.includes(job.status)) {
      throw refuseJob('INVALID_STATE', 'job is not in a runnable state');
    }
    return;
  }
  if (job.status !== 'queued') {
    throw refuseJob(
      'JOB_NOT_QUEUED',
      `job ${job.id} is ${job.status}: \`prepare\` fails only a queued job its box could not prepare; a job dispatched to this box is failed without it`,
    );
  }
  await jobsPorts().assertMasterSessionHeld({
    deviceId,
    sessionId: prepare.sessionId,
    projectId: job.projectId,
    live: true,
  });
  if (job.heldBy !== null && job.heldBy !== prepare.sessionId) {
    throw refuseJob(
      'INVALID_STATE',
      `job ${job.id} is held by master session ${job.heldBy}, not ${prepare.sessionId}, so this box cannot fail it`,
    );
  }
}

export const jobLifecycleDeviceRoutes = new Hono<{ Variables: DeviceVars }>();

// ISS-449 (ISS-442 C3 / I3) — explicit runner ACK for the dispatch→ack hop.
// The runner calls this right after its pre-claim preflight passes (ISS-451)
// and before spawning the agent; the first job_event batch stamps the ack
// when this call was lost (events-routes.ts). Idempotent: a repeat
// call (or a call racing the event fallback) keeps the first timestamp and
// reports `acked:false`. A terminal job is NOT an error — the runner treats
// ack as best-effort and must not abort the job over a late/lost ack.
jobLifecycleDeviceRoutes.post(
  '/:id/ack',
  requireDevice(),
  ON_DEVICE,
  zValidator('param', jobIdParamSchema),
  zValidator('json', ackBodySchema),
  async (c) => {
    const { id } = c.req.valid('param');
    const body = c.req.valid('json');
    const device = c.get('device');

    const job = await loadJob(id);
    assertJobOnDevice(job, device.id);

    if (job.ackedAt) {
      return c.json({
        jobId: job.id,
        status: job.status,
        ackedAt: job.ackedAt.toISOString(),
        acked: false,
      });
    }

    const now = new Date();
    const updated = await ackJob(job, device.id, body.skillsRanWith ?? null, now);
    if (!updated) {
      const fresh = await loadJob(id);
      return c.json({
        jobId: fresh.id,
        status: fresh.status,
        ackedAt: fresh.ackedAt ? fresh.ackedAt.toISOString() : null,
        acked: false,
      });
    }
    return c.json({
      jobId: updated.id,
      status: updated.status,
      ackedAt: now.toISOString(),
      acked: true,
    });
  },
);

jobLifecycleDeviceRoutes.post(
  '/:id/fail',
  requireDevice(),
  ON_DEVICE_OR_PREPARED,
  zValidator('param', jobIdParamSchema),
  zValidator('json', failBodySchema),
  async (c) => {
    const { id } = c.req.valid('param');
    const { prepare, ...input } = c.req.valid('json');
    const device = c.get('device');

    const job = await loadJob(id);
    await assertMayFail(job, device.id, prepare);

    return c.json(
      await failJobFromRunner(job, { ...input, preparedUnder: prepare?.sessionId }, device.id),
    );
  },
);

/**
 * ISS-785 — device-scoped kill-ack for a `job.cancel` frame. It stamps
 * `killConfirmedAt`/`killOutcome` (first ack wins — idempotent) and appends a
 * `kill_ack` audit event, then returns 200 whether or not the job is still
 * active. `resolveKillConfirmation` (jobs/kill-gate.ts) is the ONLY reader of
 * those columns, and for the kill-before-reap gate that is all the ack does.
 * `recorded:false` in the response means the ack was audited but not stamped —
 * see the guard below.
 *
 * For a job a person asked to cancel, a `killed` ack is also the box saying the
 * process is gone, which settles the job `cancelled` (`settled:true`). A
 * `not_found` settles nothing: a box older than ISS-252 answers it for a pool
 * pane it cannot see while that pane runs on.
 */
jobLifecycleDeviceRoutes.post(
  '/:id/kill-ack',
  requireDevice(),
  ON_DEVICE,
  zValidator('param', jobIdParamSchema),
  zValidator('json', killAckBodySchema),
  async (c) => {
    const { id } = c.req.valid('param');
    const { outcome } = c.req.valid('json');
    const device = c.get('device');

    const job = await loadJob(id);
    assertJobOnDevice(job, device.id);

    const recorded = job.killRequestedAt !== null;
    await confirmJobKill(id, outcome, device.id, recorded);
    const settled =
      outcome === 'killed' && job.cancellationRequested
        ? await settleConfirmedCancel({
            jobId: id,
            deviceId: device.id,
            reason: "cancel confirmed: the runner killed the job's process",
          })
        : null;

    return c.json({ jobId: id, killOutcome: outcome, acked: true, recorded, settled: !!settled });
  },
);

// Auth applied per-handler — see comment in jobs/routes.ts on why a bare
// `.use('*')` would 401 device-only sibling routes.
export const jobLifecycleUserRoutes = new Hono<{ Variables: AuthVars }>();

jobLifecycleUserRoutes.post(
  '/:id/cancel',
  requireAuth(),
  assertEmailVerified(),
  zValidator('param', jobIdParamSchema),
  requiresByRule(
    'jobs/lifecycle-routes.ts:assertMayCancelJob',
    "project.write on the job's project, or a Forge operator (ADMIN_ONLY)",
  ),
  zValidator('json', cancelBodySchema),
  async (c) => {
    const { id } = c.req.valid('param');
    const userId = c.get('userId');

    const job = await loadJob(id);
    await assertMayCancelJob(job.projectId, userId);

    const body = c.req.valid('json');

    const result = await cancelJob(id, {
      actorUserId: userId,
      actorAgency: restActor(c).agency,
      reason: body.reason ?? 'manual cancel (REST)',
      source: 'rest',
    });
    return c.json(result);
  },
);

jobLifecycleUserRoutes.post(
  '/:id/resume',
  requireAuth(),
  assertEmailVerified(),
  zValidator('param', jobIdParamSchema),
  zValidator('json', cancelBodySchema),
  requiresOnResolved('project.write', 'the project of the job the path names'),
  async (c) => {
    const { id } = c.req.valid('param');
    const userId = c.get('userId');
    const job = await loadJob(id);
    requireDeclared(await loadProjectAccess(job.projectId, userId));
    const result = await resumeHeldJob(id, {
      actorUserId: userId,
      actor: restActor(c),
      reason: c.req.valid('json').reason ?? 'manual resume (REST)',
      source: 'rest',
    });
    return c.json(result);
  },
);

jobLifecycleUserRoutes.post(
  '/:id/retry',
  requireAuth(),
  assertEmailVerified(),
  zValidator('param', jobIdParamSchema),
  requiresByRule(
    'jobs/lifecycle-routes.ts:assertMayRetryJob',
    "the project's placed master, or a person holding project.admin on the job's project",
  ),
  zValidator('json', retryBodySchema),
  async (c) => {
    const { id } = c.req.valid('param');
    const userId = c.get('userId');
    const job = await loadJob(id);
    await assertMayRetryJob(job.projectId, userId);
    const result = await retryStoppedJob(id, {
      actorUserId: userId,
      reason: c.req.valid('json').reason,
      source: 'rest',
    });
    return c.json(result, 201);
  },
);
