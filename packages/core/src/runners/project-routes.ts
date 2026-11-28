import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { type AuthVars, assertEmailVerified, requireAuth, restActor } from '../middleware/auth.js';
import { gatedRoutes } from '../middleware/gated-routes.js';
import { badRequest, idParamSchema } from '../middleware/route-errors.js';
import { noQuery, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import { assertRunnerCapabilities } from './capabilities.js';
import { clearRunnerFaultFlags } from './clear-fault-flags.js';
import { runnersPorts } from './ports.js';
import {
  bindDeviceRunner,
  listProjectRunnerPools,
  ownedDeviceForBind,
  projectHasRunner,
} from './project-binding.js';
import { deleteProjectRunner, patchProjectRunner } from './writes.js';

// ISS-172 Slice A — runner-shaped binding endpoints. `POST /:id/runners`
// upserts a (project, device, 'claude-code') runner row; `DELETE
// /:id/runners/:runnerId` removes one binding (other projects' runners on
// the same device are untouched).

const createRunnerBodySchema = z
  .object({
    deviceId: z.uuid(),
    capabilities: z.record(z.string(), z.unknown()).optional(),
    // ISS-271 — per (device × project) repo checkout. Optional at bind time:
    // a web bind may leave them null until the operator sets the path later.
    repoPath: z.string().trim().max(500).nullable().optional(),
    branch: z.string().trim().max(100).nullable().optional(),
  })
  .strict();

export const projectRunnerRoutes = gatedRoutes<{ Variables: AuthVars }>(
  requireAuth(),
  assertEmailVerified(),
);

// Project-centric runner list — the device pools serving THIS project, with
// device identity + live provision status. Powers the project Runners screen
// (the inverse of the device-centric GET /api/devices/:id/runners). Any member.
projectRunnerRoutes.get(
  '/:id/runners',
  zValidator('param', idParamSchema),
  requiresOnParam('project.read', 'id'),
  noQuery,
  async (c) => {
    const { id } = c.req.valid('param');

    const rows = await listProjectRunnerPools(id);

    return c.json(
      rows.map((r) => ({ ...r, poolRead: runnersPorts().readRunnerPoolRead(r.poolRead) })),
    );
  },
);

const ADMIN = requiresOnParam('project.admin', 'id');

projectRunnerRoutes.post(
  '/:id/runners',
  zValidator('param', idParamSchema),
  ADMIN,
  zValidator('json', createRunnerBodySchema),
  async (c) => {
    const { id } = c.req.valid('param');
    const { deviceId, capabilities, repoPath, branch } = c.req.valid('json');
    assertRunnerCapabilities(capabilities);
    const userId = c.get('userId');

    const device = await ownedDeviceForBind(deviceId, userId);

    const runner = await bindDeviceRunner({
      projectId: id,
      device,
      capabilities,
      checkout: { repoPath, branch },
      actor: restActor(c),
    });

    if (!runner) {
      throw new HTTPException(500, {
        message: 'runner upsert returned no row',
        cause: { code: 'RUNNER_UPSERT_FAILED' },
      });
    }

    return c.json(runner, 201);
  },
);

const runnerParamSchema = z.object({ id: z.uuid(), runnerId: z.uuid() });

// ISS-271 — update the per-device repo checkout (and capabilities) on a
// runner row. Web and the CLI `forge-runner bind` both write here, so the
// server stays the single source of truth for the runner working dir.
const patchRunnerBodySchema = z
  .object({
    repoPath: z.string().trim().max(500).nullable().optional(),
    branch: z.string().trim().max(100).nullable().optional(),
    capabilities: z.record(z.string(), z.unknown()).optional(),
    exclusive: z
      .boolean()
      .describe(
        'true reserves this box for work that declares what it needs (an issue labelled needs:macos, needs:linux or needs:windows): it is offered no master, chat turn or other work that declares nothing; false lifts it. Merged into the capabilities the binding holds, so no capabilities JSON is written by hand',
      )
      .optional(),
    labels: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
  })
  .strict();

projectRunnerRoutes.patch(
  '/:id/runners/:runnerId',
  zValidator('param', runnerParamSchema),
  ADMIN,
  zValidator('json', patchRunnerBodySchema),
  async (c) => {
    const { id, runnerId } = c.req.valid('param');
    const { repoPath, branch, capabilities, exclusive, labels } = c.req.valid('json');
    assertRunnerCapabilities(capabilities);
    // a handler's check, never a schema refinement: the two ways to say it must agree, or neither wins
    if (
      exclusive !== undefined &&
      capabilities !== undefined &&
      'exclusive' in capabilities &&
      capabilities.exclusive !== exclusive
    ) {
      throw badRequest({
        exclusive: `exclusive is ${exclusive} but capabilities.exclusive is ${JSON.stringify(capabilities.exclusive)}; send one of them, or make them agree`,
      });
    }

    const runner = await patchProjectRunner(id, runnerId, {
      repoPath,
      branch,
      capabilities,
      exclusive,
      labels,
    });

    if (!runner) {
      throw new HTTPException(404, {
        message: 'runner not found',
        cause: { code: 'RUNNER_NOT_FOUND' },
      });
    }

    return c.json(runner);
  },
);

projectRunnerRoutes.post(
  '/:id/runners/:runnerId/clear-error',
  zValidator('param', runnerParamSchema),
  ADMIN,
  async (c) => {
    const { id, runnerId } = c.req.valid('param');

    if (!(await projectHasRunner(id, runnerId))) {
      throw new HTTPException(404, {
        message: 'runner not found',
        cause: { code: 'RUNNER_NOT_FOUND' },
      });
    }

    const cleared = await clearRunnerFaultFlags(runnerId, id);
    return c.json({ runnerId, cleared });
  },
);

projectRunnerRoutes.delete(
  '/:id/runners/:runnerId',
  zValidator('param', runnerParamSchema),
  ADMIN,
  async (c) => {
    const { id, runnerId } = c.req.valid('param');

    // Idempotent: 204 whether the runner existed or not, mirroring the old
    // PUT/DELETE /:id/devices/:deviceId contract.
    await deleteProjectRunner(id, runnerId);
    return c.body(null, 204);
  },
);
