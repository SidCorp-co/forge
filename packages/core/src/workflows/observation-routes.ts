// The observation calls of a workflow (`POST`/`GET …/workflows/:workflow/observations`), which take
// a workflow by its uuid or its flow and resolve it in the service, behind the workflow routes' auth.

import { type Context, Hono } from 'hono';
import { z } from 'zod';
import { egressForRequest } from '../lib/data-egress.js';
import { refused } from '../lib/refusal.js';
import type { AuthVars } from '../middleware/auth.js';
import { invalid, noQuery, strictBody, zValidator } from '../middleware/zod-validator.js';
import { WRITE_OBSERVATION_SHAPE, writeObservationSchema } from './observation-schema.js';
import { listObservations, observationAs, writeObservation } from './observations.js';
import { OBSERVATION_WRITE, READ } from './route-declarations.js';
import type { WorkflowWriter } from './service.js';

export const observationRoutes = new Hono<{ Variables: AuthVars }>();

function writerOf(c: Context<{ Variables: AuthVars }>): WorkflowWriter {
  const agency = c.get('agency');
  if (!agency) throw new Error('workflows: a write reached its handler without an auth gate');
  return { userId: c.get('userId'), agency };
}

export const workflowRefParam = zValidator(
  'param',
  z.object({ id: z.uuid(), workflow: z.string().trim().min(1).max(200) }),
  invalid('invalid path: a project uuid and a workflow uuid or flow'),
);

observationRoutes.post(
  '/:id/workflows/:workflow/observations',
  workflowRefParam,
  OBSERVATION_WRITE,
  strictBody(writeObservationSchema, WRITE_OBSERVATION_SHAPE),
  async (c) => {
    const { id, workflow } = c.req.valid('param');
    const outcome = await writeObservation({
      projectId: id,
      workflow,
      writer: writerOf(c),
      write: c.req.valid('json'),
    });
    if (!outcome.ok) return refused(c, outcome.refusals, 'WORKFLOW_REFUSED');
    return c.json({ observation: outcome.observation }, outcome.created ? 201 : 200);
  },
);

observationRoutes.get(
  '/:id/workflows/:workflow/observations',
  workflowRefParam,
  READ,
  noQuery,
  async (c) => {
    const { id, workflow } = c.req.valid('param');
    return c.json(await listObservations(id, workflow));
  },
);

observationRoutes.get(
  '/:id/workflows/:workflow/observations/:at',
  zValidator(
    'param',
    z.object({
      id: z.uuid(),
      workflow: z.string().trim().min(1).max(200),
      at: z.string().trim().min(1).max(64),
    }),
    invalid(
      'invalid path: a project uuid, a workflow uuid or flow, and latest, a commit sha or an observation id',
    ),
  ),
  READ,
  noQuery,
  async (c) => {
    const { id, workflow, at } = c.req.valid('param');
    return c.json({
      observation: await egressForRequest(
        c.get('agency'),
        id,
        'design',
        await observationAs(id, workflow, at),
        `workflow ${workflow} observation ${at}`,
      ),
    });
  },
);
