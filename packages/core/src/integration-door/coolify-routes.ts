/**
 * The Coolify deploy commands over REST — the one door to them. The forge CLI
 * calls these; core's MCP server carries no delivery tool.
 *
 * Registered ONTO `integrationsRoutes` rather than mounted as a second router
 * on `/api/projects`: a sub-app's `use('*')` covers every path under its mount
 * prefix whether or not it handles them (ISS-719), so a second router there
 * would put another auth chain in front of every project route. The handlers
 * live here to keep routes.ts inside its size budget; the registration is two
 * lines there.
 *
 * `coolify` is a literal segment among sibling routes that take `:id`. No GET
 * on `/:projectId/integrations/:id` exists today, so nothing shadows it — but
 * adding one would, and no test here can see that happen.
 *
 * `confirm-prod-deploy` moved here from routes.ts with the rest: it is a
 * Coolify route that happened to live in the provider-agnostic file.
 */

import { JOB_ACT_HEADER } from '@forge/contracts/jobs';
import type { Context, Hono, MiddlewareHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { deployWebOnly } from '../fast-lane/index.js';
import {
  type CoolifyConfig,
  type CoolifySecrets,
  credentialFromSecrets,
  type DeployCaller,
  fetchCoolifyApplications,
} from '../integrations/deploy/index.js';
import {
  buildContextFromBinding,
  findBindingWithConnectionById,
  notFound,
} from '../integrations/index.js';
import { providerRefused } from '../lib/provider-refusal.js';
import type { AuthVars } from '../middleware/auth.js';
import { noQuery, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import {
  assertAttemptHoldsRun,
  assertNoOtherJobHolds,
  coolifyDeliveryStatus,
  listApplicationsForIntegration,
  listCoolifyIntegrations,
  refuseCoolify,
  resolveCoolifyTargets,
  runCoolifyCancel,
  runCoolifyDeploy,
} from '../release-batch/index.js';
import { coolifyRefusal, given } from './coolify-access.js';
import { registerCoolifyCreateRoute } from './coolify-create-app.js';
import { registerCoolifyEnvRoutes } from './coolify-env-routes.js';
import { coolifyDeploymentLogs, coolifyRuntimeLogs, RUNTIME_LOG_KEYS } from './coolify-logs.js';
import { registerCoolifyResourceRoutes } from './coolify-resource-routes.js';

const deployBodySchema = z
  .object({
    issueId: z.uuid().optional(),
    pipelineRunId: z.uuid().optional(),
    integrationId: z.uuid().optional(),
    /** The fast lane's web-only deploy (REQ-39 BC-7): only these targets, behind its guard. */
    targets: z.array(z.string().min(1).max(100)).min(1).max(5).optional(),
    target: z.string().min(1).max(100).optional(),
    /** Send it although the same run, binding and commit was already sent (ISS-1116). */
    redeploy: z.boolean().optional(),
    overReleaseJob: z.uuid().optional(),
  })
  .strict()
  .refine((b) => !(b.targets && b.pipelineRunId), {
    path: ['targets'],
    message:
      '`targets` is the fast lane web-only deploy, which deploys by issue or binding; a release run (pipelineRunId) deploys every target',
  })
  .refine((b) => !(b.target && (b.pipelineRunId || b.targets)), {
    path: ['target'],
    message:
      '`target` names one binding target to deploy by issue or binding; a release run (pipelineRunId) deploys every target, and `targets` is the fast lane web-only deploy behind its guard: send one of them',
  });

const cancelBodySchema = z
  .object({
    integrationId: z.uuid().optional(),
    deploymentUuid: z.string().min(1).max(200).optional(),
  })
  .strict();

const applicationsBodySchema = z.union([
  z.object({ integrationId: z.uuid() }).strict(),
  z.object({ baseUrl: z.string().url().max(500), apiToken: z.string().min(8).max(2000) }).strict(),
]);

const integrationQuerySchema = z.object({ integrationId: z.string().optional() });

/** `lines` is rejected outside 1..1000, never clamped into it. */
const linesSchema = z.coerce.number().int().min(1).max(1000).optional();

const logsQuerySchema = z
  .object({
    integrationId: z.uuid().optional(),
    deploymentUuid: z.string().min(1).max(200).optional(),
    lines: linesSchema,
  })
  .strict();

const runtimeLogsQuerySchema = z
  .object({
    integrationId: z.uuid().optional(),
    environment: z.string().min(1).max(100).optional(),
    resourceUuid: z.string().min(1).max(200).optional(),
    service: z.string().min(1).max(100).optional(),
    lines: linesSchema,
  })
  .strict();

// Membership is refused before the input is read, so a stranger learns nothing from a 400.
const projectMember = requiresOnParam('project.read', 'projectId');

/** The one rule for a Coolify act that changes what is running: `deploys.run` on the project. */
const coolifyRun = requiresOnParam('deploys.run', 'projectId');

/**
 * Who asks for a deploy, as the deploy records it (ISS-1116): a repeat is answered with the deploy
 * already sent and by whom, a box's credential, a token or a person's session.
 */
function deployCaller(c: Context<{ Variables: AuthVars }>): DeployCaller {
  const principal = c.get('principal');
  const box = c.get('patDeviceId') ?? c.get('deviceId');
  const token = c.get('patTokenId');
  const via = box
    ? `box ${box.slice(0, 8)}`
    : principal === 'pat' && token
      ? `token ${token.slice(0, 8)}`
      : 'a signed-in session';
  return { userId: c.get('userId'), agency: c.get('agency') ?? 'unknown', via };
}

/** Coolify's own answer, named: unmapped it reached the caller as a bare INTERNAL_ERROR (ISS-1346). */
async function answer(c: Context, run: () => Promise<unknown>): Promise<Response> {
  try {
    return c.json(await run());
  } catch (err) {
    const said = coolifyRefusal(err);
    if (said === null) throw err;
    throw providerRefused(said, 'COOLIFY_API_ERROR');
  }
}

type Routes = Hono<{ Variables: AuthVars }>;

export function registerCoolifyDeployRoutes(routes: Routes): void {
  registerCommandRoutes(routes);
  registerSetupRoutes(routes);
}

/** Deploy and cancel, the env door, and the reads that show where they stand. */
function registerCommandRoutes(routes: Routes): void {
  registerLogRoutes(routes);
  registerCoolifyEnvRoutes(routes, answer);
  registerCoolifyResourceRoutes(routes, answer);
  routes.get(
    '/:projectId/integrations/coolify/status',
    projectMember,
    zValidator('query', integrationQuerySchema),
    (c) => {
      const { integrationId } = c.req.valid('query');
      const projectId = c.req.param('projectId');
      return answer(c, () => coolifyDeliveryStatus({ projectId, ...given({ integrationId }) }));
    },
  );
  routes.post(
    '/:projectId/integrations/coolify/deploy',
    coolifyRun,
    zValidator('json', deployBodySchema),
    async (c) => {
      const { targets, overReleaseJob, ...body } = c.req.valid('json');
      const projectId = c.req.param('projectId');
      // a release attempt a later one superseded deploys nothing (ISS-1410)
      await assertAttemptHoldsRun(c.req.header(JOB_ACT_HEADER), body.pipelineRunId ?? null);
      await assertNoOtherJobHolds({
        header: c.req.header(JOB_ACT_HEADER),
        projectId,
        runId: body.pipelineRunId ?? null,
        overReleaseJob,
      });
      return answer(c, () =>
        targets
          ? deployWebOnly({
              projectId,
              targets,
              ...given({ issueId: body.issueId, integrationId: body.integrationId }),
            })
          : runCoolifyDeploy({ projectId, ...body, sentBy: deployCaller(c) }),
      );
    },
  );
  routes.post(
    '/:projectId/integrations/coolify/cancel',
    coolifyRun,
    zValidator('json', cancelBodySchema),
    (c) =>
      answer(c, () =>
        runCoolifyCancel({ projectId: c.req.param('projectId'), ...c.req.valid('json') }),
      ),
  );
}

const refuseLogAct = (asked: string) =>
  refuseCoolify(
    'COOLIFY_LOG_READ_ONLY',
    `the running log door only reads: it exposes no write, restart or exec, and refuses ${asked}. GET it with ${RUNTIME_LOG_KEYS.join(', ')}`,
  );

const readOnlyLog: MiddlewareHandler<{ Variables: AuthVars }> = async (c, next) => {
  const verb = c.req.path.split('/runtime-logs')[1]?.replace(/^\/|\/$/g, '');
  const asked = [
    ...(c.req.method === 'GET' || c.req.method === 'HEAD' ? [] : [`method ${c.req.method}`]),
    ...(verb ? [`path /${verb}`] : []),
  ];
  if (asked.length === 0) return next();
  throw refuseLogAct(asked.join(', '));
};

/**
 * A deployment's build log and a target's live container log, scrubbed and tailed. Compare
 * `logsDigest` across reads to tell a log that has not moved from a stale one.
 */
function registerLogRoutes(routes: Routes): void {
  routes.get(
    '/:projectId/integrations/coolify/logs',
    projectMember,
    zValidator('query', logsQuerySchema),
    (c) => answer(c, () => coolifyDeploymentLogs(c.req.param('projectId'), c.req.valid('query'))),
  );
  routes.all('/:projectId/integrations/coolify/runtime-logs/*', readOnlyLog);
  routes.get(
    '/:projectId/integrations/coolify/runtime-logs',
    projectMember,
    zValidator('query', runtimeLogsQuerySchema, (r) => {
      const asked = r.success
        ? []
        : r.error.issues.flatMap((i) => (i.code === 'unrecognized_keys' ? i.keys : []));
      if (asked.length > 0) throw refuseLogAct(asked.join(', '));
    }),
    (c) => answer(c, () => coolifyRuntimeLogs(c.req.param('projectId'), c.req.valid('query'))),
  );
}

/** What a binding is set up with: its integrations, the applications to pick, the bound targets. */
function registerSetupRoutes(routes: Routes): void {
  registerCoolifyCreateRoute(routes, answer);
  routes.get(
    '/:projectId/integrations/coolify',
    requiresOnParam('project.read', 'projectId'),
    noQuery,
    async (c) => {
      const projectId = c.req.param('projectId');
      return c.json(await listCoolifyIntegrations(projectId));
    },
  );
  routes.get(
    '/:projectId/integrations/coolify/applications',
    projectMember,
    zValidator('query', integrationQuerySchema),
    (c) => {
      const { integrationId } = c.req.valid('query');
      const projectId = c.req.param('projectId');
      return answer(c, () =>
        listApplicationsForIntegration({ projectId, ...given({ integrationId }) }),
      );
    },
  );
  routes.post(
    '/:projectId/integrations/coolify/applications',
    projectMember,
    zValidator('json', applicationsBodySchema),
    async (c) => {
      const body = c.req.valid('json');
      const auth =
        'integrationId' in body
          ? await boundCredential(c.req.param('projectId'), body.integrationId)
          : { baseUrl: body.baseUrl, apiToken: body.apiToken };
      return c.json({ applications: (await fetchCoolifyApplications(auth)).slice(0, 500) });
    },
  );
  routes.get(
    '/:projectId/integrations/coolify/targets',
    projectMember,
    zValidator('query', integrationQuerySchema),
    (c) => {
      const { integrationId } = c.req.valid('query');
      const projectId = c.req.param('projectId');
      return answer(c, () => resolveCoolifyTargets({ projectId, ...given({ integrationId }) }));
    },
  );
  routes.post(
    '/:projectId/integrations/:id/confirm-prod-deploy',
    requiresOnParam('project.admin', 'projectId'),
    async (c) => {
      // the one confirm door, which the owner's word in his room reaches too (ISS-1441)
      const { confirmProdDeployOf, NOT_PRODUCTION_BINDING } = await import(
        '../release-batch/index.js'
      );
      const out = await confirmProdDeployOf({
        projectId: c.req.param('projectId'),
        bindingId: c.req.param('id'),
        userId: c.get('userId'),
      });
      if (out.ok) return c.json(out.result);
      if (out.why === 'unknown_binding') throw notFound();
      throw new HTTPException(400, {
        message: NOT_PRODUCTION_BINDING,
        cause: { code: 'NOT_LIVE_BINDING' },
      });
    },
  );
}

async function boundCredential(projectId: string, integrationId: string) {
  const existing = await findBindingWithConnectionById(integrationId);
  if (
    !existing ||
    existing.binding.projectId !== projectId ||
    existing.binding.provider !== 'coolify'
  ) {
    throw notFound();
  }
  const ctx = buildContextFromBinding<CoolifyConfig, CoolifySecrets>(existing);
  if (!ctx.config?.baseUrl || !ctx.secrets?.apiToken) {
    throw refuseCoolify(
      'MISSING_CREDENTIALS',
      'this Coolify connection is missing its baseUrl or apiToken; reconnect it with both',
    );
  }
  return credentialFromSecrets(ctx.config, ctx.secrets);
}
