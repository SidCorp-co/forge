import { REASON_LINE_MAX, REASON_TEXT_MAX } from '@forge/contracts/comments';
import { ANSWER_VIEWS } from '@forge/contracts/projection';
import { WORKFLOW_STEP_ID } from '@forge/contracts/workflow-health';
import { DESIGN_VIEWS } from '@forge/contracts/workflows';
import { type Context, Hono } from 'hono';
import { z } from 'zod';
import { egressForRequest } from '../lib/data-egress.js';
import { refused } from '../lib/refusal.js';
import { type AuthVars, assertEmailVerified, requireAuth } from '../middleware/auth.js';
import {
  invalid,
  noQuery,
  readElsewhere,
  strictBody,
  zValidator,
} from '../middleware/zod-validator.js';
import { DESIGN_DECISIONS } from './design.js';
import { readDesignAs } from './design-read.js';
import { readRepinPlanAs, repinAs } from './design-repin-service.js';
import { decideDesignAs, linkBuildAs, proposeDesign, withdrawDesignAs } from './design-service.js';
import { unlinkBuildAs } from './build-unlink.js';
import { answerDesign, writeView } from './design-write-answer.js';
import { readWorkflowHealthAs } from './health-read.js';
import { listWorkflowsWithHealthAs } from './listed.js';
import { WRITE_OBSERVATION_SHAPE, writeObservationSchema } from './observation-schema.js';
import { listObservations, observationAs, writeObservation } from './observations.js';
import { designReadOf, workflowSummaryOf } from './projection.js';
import { createBodyOf, type IgnoredField, ignoredByWrite, readBackOf } from './read-back.js';
import { DESIGN, DESIGN_APPROVER, OBSERVATION_WRITE, READ, WRITE } from './route-declarations.js';
import {
  createWorkflow,
  readWorkflowAs,
  updateWorkflow,
  type WorkflowOutcome,
  type WorkflowWriter,
  writtenWorkflowView,
} from './service.js';
import { readSystemGraphAs } from './system-graph-read.js';
import { projectTemplateRoutes } from './template-routes.js';
import { viewerActs } from './viewer-acts.js';

export const workflowRoutes = new Hono<{ Variables: AuthVars }>();

for (const path of [
  '/:id/workflows',
  '/:id/workflows/*',
  '/:id/workflow-templates',
  '/:id/workflow-templates/*',
]) {
  workflowRoutes.use(path, requireAuth(), assertEmailVerified());
}

// a project's own templates, merged with the built-ins, behind its access (template-routes.ts)
workflowRoutes.route('/', projectTemplateRoutes);

const idParam = zValidator(
  'param',
  z.object({ id: z.uuid() }),
  invalid('invalid path: the project id is a uuid'),
);

const workflowParam = zValidator(
  'param',
  z.object({ id: z.uuid(), workflow: z.uuid() }),
  invalid('invalid path: the project and the workflow are uuids'),
);

const envelope = zValidator('json', z.unknown());

// the workflow row holds its head alone; the revisions a workflow keeps are its proposed designs,
// read on the two routes that take `revision`
const headQuery = zValidator(
  'query',
  z.strictObject({}),
  readElsewhere({
    revision:
      'This read answers the current revision; a past revision is read at /design?view=steps&revision=<n> or /system-graph?revision=<n>.',
  }),
);

const listView = zValidator(
  'query',
  z.strictObject({ view: z.enum(ANSWER_VIEWS).optional() }),
  invalid('invalid query: view? (summary | full, full by default)'),
);

const designView = zValidator(
  'query',
  z.strictObject({
    view: z.enum(DESIGN_VIEWS).optional(),
    revision: z.coerce.number().int().min(1).optional(),
    stepFrom: z.coerce.number().int().min(1).optional(),
    stepTo: z.coerce.number().int().min(1).optional(),
  }),
  invalid(
    'invalid query: view? (summary | steps | full, full by default), and with view=steps revision?, stepFrom?, stepTo? (whole numbers from 1)',
  ),
);

function writerOf(c: Context<{ Variables: AuthVars }>): WorkflowWriter {
  const agency = c.get('agency');
  if (!agency) throw new Error('workflows: a write reached its handler without an auth gate');
  return { userId: c.get('userId'), agency };
}

async function answer(c: Context, outcome: WorkflowOutcome, readBack?: readonly IgnoredField[]) {
  if (!outcome.ok) return refused(c, outcome.refusals, 'WORKFLOW_REFUSED');
  const ignored = readBack ? ignoredByWrite(readBack, outcome.issueUnused) : undefined;
  return c.json(
    {
      ...(await writtenWorkflowView(outcome.row, outcome.document)),
      created: outcome.created,
      ...(ignored ? { ignored } : {}),
    },
    outcome.created ? 201 : 200,
  );
}

workflowRoutes.post('/:id/workflows', idParam, DESIGN, envelope, async (c) => {
  const { baseRevision, document, ignored } = createBodyOf(c.req.valid('json'));
  const projectId = c.req.valid('param').id;
  return answer(
    c,
    await createWorkflow({ projectId, writer: writerOf(c), baseRevision, raw: document }),
    ignored.length > 0 ? ignored : undefined,
  );
});

workflowRoutes.get('/:id/workflows', idParam, READ, listView, async (c) => {
  const { id } = c.req.valid('param');
  const viewer = { userId: c.get('userId'), agency: c.get('agency') ?? 'human' };
  const listed = await egressForRequest(
    c.get('agency'),
    id,
    'design',
    await listWorkflowsWithHealthAs(viewer, id),
    'the workflows',
  );
  const workflows =
    c.req.valid('query').view === 'summary' ? listed.map(workflowSummaryOf) : listed;
  return c.json({
    workflows,
    returned: workflows.length,
    canWrite: (await viewerActs(viewer, id)).canWrite,
  });
});

workflowRoutes.get('/:id/workflows/:workflow', workflowParam, READ, headQuery, async (c) => {
  const { id, workflow } = c.req.valid('param');
  return c.json(
    await egressForRequest(
      c.get('agency'),
      id,
      'design',
      await readWorkflowAs(c.get('userId'), id, workflow),
      `workflow ${workflow}`,
    ),
  );
});

workflowRoutes.put('/:id/workflows/:workflow', workflowParam, DESIGN, envelope, async (c) => {
  const { id, workflow } = c.req.valid('param');
  const body = readBackOf(c.req.valid('json'), workflow);
  if (!body.ok) return refused(c, body.refusals, 'WORKFLOW_REFUSED');
  return answer(
    c,
    await updateWorkflow({
      projectId: id,
      id: workflow,
      writer: writerOf(c),
      baseRevision: body.baseRevision,
      raw: body.document,
      issue: body.issue,
      why: body.why,
    }),
    body.ignored,
  );
});

workflowRoutes.get(
  '/:id/workflows/:workflow/design',
  workflowParam,
  READ,
  designView,
  async (c) => {
    const { id, workflow } = c.req.valid('param');
    const q = c.req.valid('query');
    const design = await egressForRequest(
      c.get('agency'),
      id,
      'design',
      await readDesignAs(writerOf(c), id, workflow),
      `workflow ${workflow}`,
    );
    return c.json(
      designReadOf(design, q.view ?? 'full', {
        revision: q.revision,
        from: q.stepFrom,
        to: q.stepTo,
      }),
    );
  },
);

const graphQuery = zValidator(
  'query',
  z.strictObject({
    revision: z.coerce.number().int().min(1).optional(),
    against: z.coerce.number().int().min(1).optional(),
  }),
  invalid(
    'invalid query: revision? (the revision to read, the current one by default) and against? (a revision whose removed steps are drawn too), whole numbers from 1',
  ),
);

workflowRoutes.get(
  '/:id/workflows/:workflow/system-graph',
  workflowParam,
  READ,
  graphQuery,
  async (c) => {
    const { id, workflow } = c.req.valid('param');
    const outcome = await readSystemGraphAs({
      userId: c.get('userId'),
      projectId: id,
      workflowId: workflow,
      ...c.req.valid('query'),
    });
    if (!outcome.ok) return refused(c, outcome.refusals, 'WORKFLOW_REFUSED');
    return c.json(
      await egressForRequest(c.get('agency'), id, 'design', outcome.graph, `workflow ${workflow}`),
    );
  },
);

workflowRoutes.post(
  '/:id/workflows/:workflow/design/propose',
  workflowParam,
  writeView,
  DESIGN,
  strictBody(
    z.strictObject({
      revision: z.number().int().min(1),
      issue: z.string().trim().min(1).max(200).optional(),
    }),
    '{ revision, issue? } names the workflow revision being proposed and the issue it is drawn under',
  ),
  async (c) => {
    const { id, workflow } = c.req.valid('param');
    const { revision, issue } = c.req.valid('json');
    return answerDesign(
      c,
      await proposeDesign({ projectId: id, id: workflow, writer: writerOf(c), revision, issue }),
      'propose',
      c.req.valid('query').view,
    );
  },
);

workflowRoutes.post(
  '/:id/workflows/:workflow/design/decision',
  workflowParam,
  writeView,
  DESIGN_APPROVER,
  strictBody(
    z.strictObject({
      revision: z.number().int().min(1),
      decision: z.enum(DESIGN_DECISIONS),
      reason: z.string().max(REASON_TEXT_MAX).nullable().optional(),
    }),
    `{ revision, decision: ${DESIGN_DECISIONS.join(' | ')}, reason? } — a return carries its reason, and an approval may carry its approver's note`,
  ),
  async (c) => {
    const { id, workflow } = c.req.valid('param');
    const body = c.req.valid('json');
    return answerDesign(
      c,
      await decideDesignAs({
        projectId: id,
        id: workflow,
        decider: writerOf(c),
        revision: body.revision,
        decision: body.decision,
        reason: body.reason ?? null,
      }),
      'decide',
      c.req.valid('query').view,
    );
  },
);

workflowRoutes.post(
  '/:id/workflows/:workflow/design/withdraw',
  workflowParam,
  writeView,
  DESIGN,
  strictBody(
    z.strictObject({ reason: z.string().max(REASON_TEXT_MAX).optional() }),
    `{ reason? } — why a design no revision of which was approved is taken back, at most ${REASON_TEXT_MAX} characters`,
  ),
  async (c) => {
    const { id, workflow } = c.req.valid('param');
    const { reason } = c.req.valid('json');
    return answerDesign(
      c,
      await withdrawDesignAs({
        projectId: id,
        id: workflow,
        writer: writerOf(c),
        reason: reason ?? null,
      }),
      'withdraw',
      c.req.valid('query').view,
    );
  },
);

workflowRoutes.get(
  '/:id/workflows/:workflow/design/repins',
  workflowParam,
  READ,
  noQuery,
  async (c) => {
    const { id, workflow } = c.req.valid('param');
    return c.json(
      await egressForRequest(
        c.get('agency'),
        id,
        'design',
        await readRepinPlanAs(writerOf(c), id, workflow),
        `workflow ${workflow} re-pins`,
      ),
    );
  },
);

workflowRoutes.post(
  '/:id/workflows/:workflow/design/repins',
  workflowParam,
  DESIGN_APPROVER,
  strictBody(
    z.strictObject({
      revision: z.number().int().min(1),
      designs: z
        .array(z.strictObject({ workflowId: z.uuid(), revision: z.number().int().min(1) }))
        .min(1)
        .max(200),
    }),
    '{ revision, designs: [{ workflowId, revision }] } names the base revision approved and each design to re-pin at the revision the plan read it at',
  ),
  async (c) => {
    const { id, workflow } = c.req.valid('param');
    const body = c.req.valid('json');
    const outcome = await repinAs({
      projectId: id,
      baseId: workflow,
      actor: writerOf(c),
      revision: body.revision,
      designs: body.designs,
    });
    if (!outcome.ok) return refused(c, outcome.refusals, 'WORKFLOW_REFUSED');
    return c.json(outcome.result);
  },
);

workflowRoutes.post(
  '/:id/workflows/:workflow/builds',
  workflowParam,
  writeView,
  WRITE,
  strictBody(
    z.strictObject({
      issue: z.string().trim().min(1).max(200),
      steps: z.array(z.string().regex(WORKFLOW_STEP_ID)).max(40).optional(),
      observedSteps: z.array(z.string().regex(WORKFLOW_STEP_ID)).max(40).optional(),
    }),
    '{ issue, steps?, observedSteps? } names the issue that builds this workflow, by uuid or key, the steps it builds when its criteria trace none, and the observed steps (nodes of the latest observation) it removes or rebuilds',
  ),
  async (c) => {
    const { id, workflow } = c.req.valid('param');
    const body = c.req.valid('json');
    return answerDesign(
      c,
      await linkBuildAs({
        projectId: id,
        id: workflow,
        actor: writerOf(c),
        issue: body.issue,
        steps: body.steps,
        observedSteps: body.observedSteps,
      }),
      'link_build',
      c.req.valid('query').view,
    );
  },
);

// A build link made by mistake is removed with its reason, kept as a decision on the issue (ISS-2335).
workflowRoutes.delete(
  '/:id/workflows/:workflow/builds',
  workflowParam,
  writeView,
  WRITE,
  strictBody(
    z.strictObject({
      issue: z.string().trim().min(1).max(200),
      reason: z.string().trim().min(1).max(REASON_LINE_MAX),
    }),
    '{ issue, reason } names the issue whose build link to this workflow was a mistake, by uuid or key, and why the link is removed',
  ),
  async (c) => {
    const { id, workflow } = c.req.valid('param');
    const body = c.req.valid('json');
    return answerDesign(
      c,
      await unlinkBuildAs({
        projectId: id,
        id: workflow,
        actor: writerOf(c),
        issue: body.issue,
        reason: body.reason,
      }),
      'unlink_build',
      c.req.valid('query').view,
    );
  },
);

const workflowRefParam = zValidator(
  'param',
  z.object({ id: z.uuid(), workflow: z.string().trim().min(1).max(200) }),
  invalid('invalid path: a project uuid and a workflow uuid or flow'),
);

workflowRoutes.post(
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

workflowRoutes.get(
  '/:id/workflows/:workflow/observations',
  workflowRefParam,
  READ,
  noQuery,
  async (c) => {
    const { id, workflow } = c.req.valid('param');
    return c.json(await listObservations(id, workflow));
  },
);

workflowRoutes.get(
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

workflowRoutes.get(
  '/:id/workflows/:workflow/health',
  workflowRefParam,
  READ,
  noQuery,
  async (c) => {
    const { id, workflow } = c.req.valid('param');
    const viewer = { userId: c.get('userId'), agency: c.get('agency') ?? 'human' };
    return c.json({
      health: await egressForRequest(
        c.get('agency'),
        id,
        'design',
        await readWorkflowHealthAs(viewer, id, workflow),
        `workflow ${workflow} health`,
      ),
    });
  },
);

export { issueRequirementDesignRoutes } from './issue-routes.js';
export { workflowTemplateCatalogueRoutes } from './template-routes.js';
