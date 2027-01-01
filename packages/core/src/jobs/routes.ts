import { UNMINTABLE_JOB_TYPES } from '@forge/contracts/jobs';
import { Hono } from 'hono';
import { z } from 'zod';
import { jobStatuses, jobTypes, modelTiers } from '../db/schema.js';
import { loadProjectAccess } from '../lib/authz.js';
import { listResponse, paginationSchema } from '../lib/pagination.js';
import { type AuthVars, assertEmailVerified, requireAuth } from '../middleware/auth.js';
import { gatedRoutes } from '../middleware/gated-routes.js';
import { badRequest, notFound } from '../middleware/route-errors.js';
import { noQuery, zValidator } from '../middleware/zod-validator.js';
import { requireDeclared, requiresOnParam, requiresOnResolved } from '../permissions/index.js';
import { openIssueRun, openOneShotRun } from '../pipeline/index.js';
import { requiredCapabilitiesFault } from '../runners/index.js';
import { readJob } from './job-queries.js';
import { noPromptMessage, poolPrompt } from './pool-served.js';
import { issueProjectId, jobDeviceSummary, listProjectJobs } from './read.js';
import { refuseJob } from './refusals.js';
import { retryLinksOf } from './retry-links.js';
import { createQueuedJob, patchJob } from './service.js';

const jobCreateSchema = z
  .object({
    type: z.enum(jobTypes),
    payload: z.record(z.string(), z.unknown()).optional(),
    issueId: z.uuid().nullable().optional(),
    modelTier: z.enum(modelTiers).nullable().optional(),
  })
  .strict();

const jobPatchSchema = z
  .object({
    payload: z.record(z.string(), z.unknown()).optional(),
    modelTier: z.enum(modelTiers).nullable().optional(),
  })
  .strict()
  .refine((o) => Object.keys(o).length > 0, { message: 'no fields to update' });

const jobListFiltersSchema = paginationSchema.extend({
  status: z.enum(jobStatuses).optional(),
  type: z.enum(jobTypes).optional(),
  issueId: z.uuid().optional(),
});

const projectIdParamSchema = z.object({ id: z.uuid() });
const jobIdParamSchema = z.object({ id: z.uuid() });

// the handler loads the job first, so its own `job not found` answer stands, then checks the
// declared permission on the job's project
const JOB_PROJECT = 'the project of the job the path names';

async function assertIssueInProject(projectId: string, issueId: string): Promise<void> {
  const issueProject = await issueProjectId(issueId);
  if (!issueProject) throw badRequest({ issueId: 'not found' });
  if (issueProject !== projectId) throw badRequest({ issueId: 'does not belong to this project' });
}

async function loadJob(jobId: string) {
  const row = await readJob(jobId);
  if (!row) throw notFound('job not found');
  return row;
}

/** A type minted only by core's own flow, or by no lane any more, is refused here by name. */
function refuseUnmintableType(type: (typeof jobTypes)[number]): void {
  const why = (UNMINTABLE_JOB_TYPES as Record<string, string | undefined>)[type];
  if (!why) return;
  const mintable = jobTypes.filter((t) => !(t in UNMINTABLE_JOB_TYPES));
  throw refuseJob(
    'JOB_TYPE_NOT_MINTABLE',
    `a \`${type}\` job is not minted here: ${why}. This route mints ${mintable.map((t) => `\`${t}\``).join(', ')}.`,
    '/type',
  );
}

export const jobProjectRoutes = gatedRoutes<{ Variables: AuthVars }>(
  requireAuth(),
  assertEmailVerified(),
);

jobProjectRoutes.post(
  '/:id/jobs',
  zValidator('param', projectIdParamSchema),
  requiresOnParam('project.write', 'id'),
  zValidator('json', jobCreateSchema),
  async (c) => {
    const { id: projectId } = c.req.valid('param');
    const input = c.req.valid('json');
    const userId = c.get('userId');

    refuseUnmintableType(input.type);
    if (input.issueId) await assertIssueInProject(projectId, input.issueId);
    if (poolPrompt(input.payload) === null) {
      throw refuseJob('POOL_JOB_NO_PROMPT', noPromptMessage(input.type), '/payload');
    }

    // ISS-101 — every job needs a pipeline_run. Issue-bound jobs attach to
    // the issue's open run; project-only jobs get a one-shot 'system' run.
    const run = input.issueId
      ? await openIssueRun({ projectId, issueId: input.issueId })
      : await openOneShotRun({
          projectId,
          kind: 'system',
          metadata: { source: 'jobs.create', type: input.type },
        });

    const inserted = await createQueuedJob({
      projectId,
      issueId: input.issueId ?? null,
      pipelineRunId: run.id,
      createdBy: userId,
      type: input.type,
      payload: input.payload ?? {},
      modelTier: input.modelTier ?? null,
    });

    return c.json(inserted, 201);
  },
);

jobProjectRoutes.get(
  '/:id/jobs',
  zValidator('param', projectIdParamSchema),
  requiresOnParam('project.read', 'id'),
  zValidator('query', jobListFiltersSchema),
  async (c) => {
    const { id: projectId } = c.req.valid('param');
    const q = c.req.valid('query');

    const { rows, total } = await listProjectJobs(
      projectId,
      { status: q.status, type: q.type, issueId: q.issueId },
      { limit: q.limit, offset: q.offset },
    );

    const retry = await retryLinksOf(rows.map((r) => r.id));
    const items = rows.map((r) => ({ ...r, retry: retry.get(r.id) ?? null }));
    return c.json(listResponse(c, items, total, q));
  },
);

// Auth is applied per-handler so the middleware doesn't intercept device-only
// paths (POST /:id/events, /:id/fail) mounted on sibling routers.
// A bare `.use('*')` would 401 those before Hono falls through to the device router.
export const jobRoutes = new Hono<{ Variables: AuthVars }>();

jobRoutes.get(
  '/:id',
  requireAuth(),
  assertEmailVerified(),
  zValidator('param', jobIdParamSchema),
  noQuery,
  requiresOnResolved('project.read', JOB_PROJECT),
  async (c) => {
    const { id } = c.req.valid('param');
    const userId = c.get('userId');

    const job = await loadJob(id);
    requireDeclared(await loadProjectAccess(job.projectId, userId));

    const device = job.deviceId ? await jobDeviceSummary(job.deviceId) : null;
    const retry = (await retryLinksOf([job.id])).get(job.id) ?? null;

    return c.json({ ...job, device, retry });
  },
);

jobRoutes.patch(
  '/:id',
  requireAuth(),
  assertEmailVerified(),
  zValidator('param', jobIdParamSchema),
  zValidator('json', jobPatchSchema),
  requiresOnResolved('project.write', JOB_PROJECT),
  async (c) => {
    const { id } = c.req.valid('param');
    const patch = c.req.valid('json');
    const userId = c.get('userId');

    const job = await loadJob(id);
    requireDeclared(await loadProjectAccess(job.projectId, userId));

    if (job.status !== 'queued') {
      throw refuseJob('JOB_NOT_QUEUED', 'jobs can only be patched while queued');
    }

    const needsFault = requiredCapabilitiesFault(patch.payload?.requiredCapabilities);
    if (needsFault) throw refuseJob('JOB_REFUSED', needsFault, '/payload/requiredCapabilities');

    const updated = await patchJob(id, {
      ...(patch.payload !== undefined ? { payload: patch.payload } : {}),
      ...(patch.modelTier !== undefined ? { modelTier: patch.modelTier } : {}),
    });
    if (!updated) throw notFound('job not found');
    return c.json(updated);
  },
);

export { jobEventsListRoutes, jobEventsRoutes } from './events-routes.js';
export { jobLifecycleDeviceRoutes, jobLifecycleUserRoutes } from './lifecycle-routes.js';
