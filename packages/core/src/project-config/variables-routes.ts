// The REST doors of a project's environment variables (REQ-80, design `environment-variables` r3):
// the list, add, change, delete and reveal (BC-1, BC-2), the audit (BC-2), agent proposals and their
// decision (BC-6), and the run door a declared run or job reads its environment's variables at (BC-8).

import { SELF_JOB } from '@forge/contracts/project-config';
import {
  createVariableRequestSchema,
  decideVariableProposalRequestSchema,
  ENV_MANAGE,
  forgeOpsDeployRequestSchema,
  mergeVariableRequestSchema,
  proposeVariableRequestSchema,
  updateVariableRequestSchema,
  VARIABLE_KEY,
} from '@forge/contracts/variables';
import { type Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { requestReader } from '../lib/authz.js';
import { RefusalError } from '../lib/refusal.js';
import { type AuthVars, assertEmailVerified, requireAuth } from '../middleware/auth.js';
import { getClientIp } from '../middleware/rate-limit.js';
import { invalid, noQuery, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresByRule, requiresOnParam } from '../permissions/index.js';
import { storedWhere } from './stored-where.js';
import { jobCredential } from './testing-secrets-routes.js';
import { mergeVariable } from './variables-merge.js';
import {
  decideVariableProposal,
  proposeVariable,
  readVariableProposals,
} from './variables-proposals.js';
import { copyVariable, readVariableEvents, revealVariable } from './variables-read.js';
import { deliverRunVariables } from './variables-run-door.js';
import { variableSecretRoutes } from './variables-secret-routes.js';
import {
  changeVariable,
  createVariable,
  readVariables,
  removeVariable,
} from './variables-service.js';
import { deployThroughTarget, syncTargetVariables } from './variables-target-door.js';

export const variableRoutes = new Hono<{ Variables: AuthVars }>();

for (const path of ['/:id/variables', '/:id/variables/*']) {
  variableRoutes.use(path, requireAuth(), assertEmailVerified());
}

const projectParam = zValidator(
  'param',
  z.object({ id: z.uuid() }),
  invalid('invalid path: the project id is a uuid'),
);
const variableParam = zValidator(
  'param',
  z.object({ id: z.uuid(), variable: z.uuid() }),
  invalid('invalid path: the project and variable ids are uuids'),
);
const proposalParam = zValidator(
  'param',
  z.object({ id: z.uuid(), proposal: z.uuid() }),
  invalid('invalid path: the project and proposal ids are uuids'),
);

const READ = requiresOnParam('project.read', 'id');
const WRITE = requiresOnParam('project.write', 'id');
const MANAGE = requiresOnParam(ENV_MANAGE, 'id');
/** A direct write: a holder of env.manage, person or agent, or the project's master outside strict (`requireWriter`). */
const WRITER = requiresByRule(
  'project-config/variables-service.ts:requireWriter',
  `env.manage, person or agent (ISS-2359); or the project's own master outside strict, a secret or file value on any environment it declares and a plain one where its tier policy lets an agent configure (REQ-129 BC-1, ISS-2034); a named secret (secret://<scope>/<name>) also passes the secret rule, project-config/secret-writer.ts:requireSecretWriter on a value and project-config/secret-merger.ts:requireSecretMerger on a merge, the stricter of the two (ISS-2411); the service refuses every other write by name`,
  { permission: 'project.write', param: 'id' },
);

variableRoutes.get('/:id/variables', projectParam, READ, noQuery, async (c) =>
  c.json(await readVariables(c.req.valid('param').id, c.get('userId'))),
);

variableRoutes.post(
  '/:id/variables',
  projectParam,
  WRITER,
  strictBody(
    createVariableRequestSchema,
    '{ key, value, environment: <declared environment> | null, secret: true | false, protected, issue? } adds a variable (REQ-80 BC-2); a named secret is the key secret://<scope>/<name>, secret, on every environment and unprotected (ISS-2411)',
  ),
  async (c) =>
    c.json(
      await createVariable(c.req.valid('param').id, c.get('userId'), c.req.valid('json')),
      201,
    ),
);

variableRoutes.get('/:id/variables/events', projectParam, READ, noQuery, async (c) =>
  c.json(await readVariableEvents(c.req.valid('param').id, c.get('userId'))),
);

variableRoutes.get(
  '/:id/variables/stored-where',
  projectParam,
  READ,
  zValidator(
    'query',
    z.strictObject({ q: z.string().trim().min(2).max(200) }),
    invalid('the query is q, the name you look for in a few words (q=HP HOME admin password)'),
  ),
  async (c) =>
    c.json(
      await storedWhere(
        requestReader(c.get('userId')),
        c.req.valid('param').id,
        c.req.valid('query').q,
      ),
    ),
);

const fromOf = (c: Context): string =>
  `${getClientIp(c) ?? 'direct'} ${c.req.header('user-agent')?.split(' ')[0] ?? 'unknown client'}`.slice(
    0,
    200,
  );

variableRoutes.get('/:id/variables/proposals', projectParam, READ, noQuery, async (c) =>
  c.json(await readVariableProposals(c.req.valid('param').id, c.get('userId'))),
);

variableRoutes.post(
  '/:id/variables/proposals',
  projectParam,
  WRITE,
  strictBody(
    proposeVariableRequestSchema,
    "{ issue?, asked?: { kind: message | case, id }, act: set | delete, key, environment, secret?, protected?, value?, reason } proposes a plain change an issue or a person's ask needs (REQ-80 BC-6); it names the issue, the ask, or both. A secret or file value is never proposed: a holder of env.manage writes it at POST /api/projects/:id/variables",
  ),
  async (c) =>
    c.json(
      await proposeVariable(c.req.valid('param').id, c.get('userId'), c.req.valid('json')),
      201,
    ),
);

variableRoutes.post(
  '/:id/variables/proposals/:proposal/decision',
  proposalParam,
  MANAGE,
  strictBody(
    decideVariableProposalRequestSchema,
    '{ decision: approve | reject, reason? } decides a proposed plain variable change (REQ-80 BC-6); a sensitive one still waiting is only rejected',
  ),
  async (c) => {
    const { id, proposal } = c.req.valid('param');
    return c.json(await decideVariableProposal(id, c.get('userId'), proposal, c.req.valid('json')));
  },
);

variableRoutes.put(
  '/:id/variables/:variable',
  variableParam,
  WRITER,
  strictBody(
    updateVariableRequestSchema,
    '{ baseVersion, value?, secret?, protected? } changes a variable against the version read; its key and scope stay (REQ-80 BC-2)',
  ),
  async (c) => {
    const { id, variable } = c.req.valid('param');
    return c.json(await changeVariable(id, c.get('userId'), variable, c.req.valid('json')));
  },
);

variableRoutes.patch(
  '/:id/variables/:variable',
  variableParam,
  WRITER,
  strictBody(
    mergeVariableRequestSchema,
    "{ set: { <key>: <value>, ... }, issue? } merges keys into a named secret's JSON value, its sign-in fields among them, without retyping it (ISS-2411)",
  ),
  async (c) => {
    const { id, variable } = c.req.valid('param');
    return c.json(await mergeVariable(id, c.get('userId'), variable, c.req.valid('json')));
  },
);

variableRoutes.delete(
  '/:id/variables/:variable',
  variableParam,
  WRITER,
  zValidator(
    'query',
    z.strictObject({
      baseVersion: z.coerce.number().int().min(1),
      issue: z.string().trim().min(1).max(200).optional(),
    }),
    invalid(
      'the query is baseVersion, the version of the variable read before deleting it, and optionally issue, the issue that needs the delete',
    ),
  ),
  async (c) => {
    const { id, variable } = c.req.valid('param');
    return c.json(
      await removeVariable(
        id,
        c.get('userId'),
        variable,
        c.req.valid('query').baseVersion,
        c.req.valid('query').issue,
      ),
    );
  },
);

variableRoutes.on(
  ['GET', 'POST'],
  '/:id/variables/:variable/reveal',
  variableParam,
  MANAGE,
  noQuery,
  async (c) => {
    const { id, variable } = c.req.valid('param');
    c.header('Cache-Control', 'no-store');
    return c.json(await revealVariable(id, c.get('userId'), variable, fromOf(c)));
  },
);

variableRoutes.post('/:id/variables/:variable/copy', variableParam, MANAGE, noQuery, async (c) => {
  const { id, variable } = c.req.valid('param');
  c.header('Cache-Control', 'no-store');
  return c.json(await copyVariable(id, c.get('userId'), variable, fromOf(c)));
});

/**
 * The target door (REQ-80 BC-10): an environment's effective variables written into its forge-ops
 * compose target's env file, on an explicit sync and on a forge-ops deploy through Forge. Each takes
 * `deploys.run`, as every act that changes what a target runs does, and answers keys and fingerprints,
 * never a value: an agent triggers the write and no value passes through its call or its output.
 */
const environmentVariableRoutes = new Hono<{ Variables: AuthVars }>();
environmentVariableRoutes.use(
  '/:id/environments/:environment/*',
  requireAuth(),
  assertEmailVerified(),
);

const environmentParam = zValidator(
  'param',
  z.object({ id: z.uuid(), environment: z.string().regex(/^[a-z][a-z0-9-]{0,62}$/) }),
  invalid('invalid path: the project id is a uuid and the environment one the project declares'),
);
const DEPLOY = requiresOnParam('deploys.run', 'id');

environmentVariableRoutes.post(
  '/:id/environments/:environment/variables/sync',
  environmentParam,
  DEPLOY,
  noQuery,
  async (c) => {
    const { id, environment } = c.req.valid('param');
    return c.json(await syncTargetVariables(id, c.get('userId'), environment));
  },
);

environmentVariableRoutes.post(
  '/:id/environments/:environment/forge-ops/deploy',
  environmentParam,
  DEPLOY,
  strictBody(
    forgeOpsDeployRequestSchema,
    "{ args: { service, version, ... } } deploys the environment's forge-ops target after writing its variables into the target's env file (REQ-80 BC-10); the target is the environment's declaration",
  ),
  async (c) => {
    const { id, environment } = c.req.valid('param');
    return c.json(await deployThroughTarget(id, c.get('userId'), environment, c.req.valid('json')));
  },
);

variableRoutes.route('/', environmentVariableRoutes);
variableRoutes.route('/', variableSecretRoutes);

/** `GET /api/jobs/:id/variables/:environment`: the run door (BC-8), under the run's own credential. */
export const jobVariableRoutes = new Hono();

const KEY = new RegExp(VARIABLE_KEY.source);

jobVariableRoutes.get(
  '/:id/variables/:environment',
  zValidator(
    'param',
    z.object({
      id: z.union([z.uuid(), z.literal(SELF_JOB)]),
      environment: z.string().regex(/^[a-z][a-z0-9-]{0,62}$/),
    }),
    invalid(
      'invalid path: the run id is a uuid or `self` (the job this credential runs), and the environment one the project declares',
    ),
  ),
  zValidator(
    'query',
    z.strictObject({
      key: z.union([z.string().regex(KEY), z.array(z.string().regex(KEY)).min(1)]).optional(),
      // the project a master reads for, where its box credential names none (ISS-1681)
      project: z.uuid().optional(),
    }),
    invalid(
      'the query is key, repeated as needed, each an environment variable name, and, for a master under a box credential that names no one project, project=<project uuid>',
    ),
  ),
  requiresByRule(
    'project-config/variables-run-door.ts:deliverRunVariables',
    "the run's own credential, on the run it runs (`self`) alone, and the environments its project declares",
  ),
  async (c) => {
    const { id, environment } = c.req.valid('param');
    const { key, project } = c.req.valid('query');
    const principal = await jobCredential(c);
    const outcome = await deliverRunVariables({
      principal,
      asked: id,
      environment,
      keys: key === undefined ? null : [key].flat(),
      project: project ?? null,
    });
    if (!outcome.ok) {
      // the run door's own refusals, answered as the testing-profile door answers them
      const { status, code, message, details } = outcome.refusal;
      if (status === 422) throw new RefusalError([{ code, path: '', detail: message }], code);
      throw new HTTPException(status, {
        message,
        cause: { code, ...(details ? { details } : {}) },
      });
    }
    c.header('Cache-Control', 'no-store');
    return c.json(outcome.delivered);
  },
);
