// Writes of a `secret://<scope>/<name>` value (ISS-2321); neither answer carries the value.

import { secretRefOf } from '@forge/contracts/project-config';
import { SUPPORT_OWNER_CREDENTIAL_SCOPE } from '@forge/contracts/support';
import { type Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { VARIABLE_SECRET_SCOPE } from '../db/schema-project-variables.js';
import { refused } from '../lib/refusal.js';
import { type AuthVars, restActor } from '../middleware/auth.js';
import { invalid, zValidator } from '../middleware/zod-validator.js';
import { requiresByRule } from '../permissions/index.js';
import { MERGEABLE_SECRET_KEYS, mergeSetRefusals } from './secret-merge-set.js';
import { adminsSaid, MASTER_MERGE_KEYS, requireSecretMerger } from './secret-merger.js';
import { mergeSecret, writeSecret } from './secret-write.js';
import { SECRET_VALUE_MAX } from './service.js';
import { secretSignInTier, signInTierRefusal } from './sign-in-tier.js';
import { callerOf, requireWriter } from './variables-service.js';

export const variableSecretRoutes = new Hono<{ Variables: AuthVars }>();

const NAME = /^[a-z][a-z0-9-]{0,62}$/;
const secretParam = zValidator(
  'param',
  z.object({ id: z.uuid(), scope: z.string().regex(NAME), name: z.string().regex(NAME) }),
  invalid(
    'invalid path: the project id is a uuid, and a secret scope or name matches ^[a-z][a-z0-9-]{0,62}$',
  ),
);
const secretBody = z.strictObject({ value: z.string().min(1).max(SECRET_VALUE_MAX) });
const mergeBody = z.strictObject({ set: z.record(z.string(), z.unknown()) });
/** A direct write of a sensitive value: env.manage, or the project's own master outside strict (`requireWriter`). */
const WRITER = requiresByRule(
  'project-config/variables-service.ts:requireWriter',
  "env.manage, person or agent; or the project's own master outside strict (ISS-2359, ISS-2321 c14, c21); the service refuses every other write by name",
  { permission: 'project.write', param: 'id' },
);
const MERGER = requiresByRule(
  'project-config/secret-merger.ts:requireSecretMerger',
  `project.admin, or outside strict the project's own master setting ${MASTER_MERGE_KEYS.join(', ')} on a test-scope secret (ISS-2095); every other merge is refused by name`,
  { permission: 'project.write', param: 'id' },
);

const secretView = (s: { ref: string; scope: string; name: string; updatedAt: Date }) => ({
  ref: s.ref,
  scope: s.scope,
  name: s.name,
  updatedAt: s.updatedAt.toISOString(),
});

const reserved = (detail: string) => [
  { code: 'SECRET_SCOPE_RESERVED' as const, path: '/scope', detail },
];

const ownerScopeSays = (id: string, done: 'written' | 'removed') =>
  `\`${SUPPORT_OWNER_CREDENTIAL_SCOPE}\` holds the owner's credential a support room acts in a product with, and it is ${done} only at ${done === 'written' ? 'PUT' : 'DELETE'} /api/projects/${id}/support/owner-credentials/<support-api binding id>.`;

function reservedScope(c: Context, id: string, scope: string) {
  if (scope === VARIABLE_SECRET_SCOPE) {
    return refused(
      c,
      reserved(
        `\`${VARIABLE_SECRET_SCOPE}\` holds the project's variable values and is written only as a variable: POST /api/projects/${id}/variables. Store this secret under another scope.`,
      ),
      'CONFIG_REFUSED',
    );
  }
  if (scope === SUPPORT_OWNER_CREDENTIAL_SCOPE) {
    return refused(c, reserved(ownerScopeSays(id, 'written')), 'CONFIG_REFUSED');
  }
  return null;
}

const vaultUnset = (code: string) =>
  new HTTPException(503, {
    message:
      'INTEGRATION_MASTER_KEY is not set on this core, so a secret cannot be encrypted; nothing was written.',
    cause: { code },
  });

variableSecretRoutes.put(
  '/:id/variables/secrets/:scope/:name',
  secretParam,
  WRITER,
  zValidator(
    'json',
    secretBody,
    invalid(
      `the body is { "value": string }, 1 to ${SECRET_VALUE_MAX} characters, and nothing else`,
      'SECRET_WRITE_SHAPE',
    ),
  ),
  async (c) => {
    const { id, scope, name } = c.req.valid('param');
    const reservedAnswer = reservedScope(c, id, scope);
    if (reservedAnswer) return reservedAnswer;
    // one writer rule for every sensitive value (ISS-2359): env.manage, or the master outside strict
    await requireWriter(await callerOf(id, c.get('userId')), `writing ${secretRefOf(scope, name)}`, {
      environment: null,
      sensitive: true,
    });
    const actor = restActor(c);
    const outcome = await writeSecret({
      projectId: id,
      scope,
      name,
      value: c.req.valid('json').value,
      actor: { id: actor.id, tokenId: actor.tokenId, agency: actor.agency },
    });
    if (!outcome.ok && 'refusals' in outcome) {
      return refused(c, outcome.refusals, 'CONFIG_REFUSED');
    }
    if (!outcome.ok) throw vaultUnset(outcome.code);
    return c.json({ ...secretView(outcome.secret), signIn: outcome.signIn });
  },
);

variableSecretRoutes.patch(
  '/:id/variables/secrets/:scope/:name',
  secretParam,
  MERGER,
  zValidator(
    'json',
    mergeBody,
    invalid(
      `the body is { "set": { ${MERGEABLE_SECRET_KEYS.map((k) => `"${k}": ${k === 'loginBody' || k === 'storage' ? 'object' : 'string'}`).join(', ')} } }, any of them, and nothing else`,
      'SECRET_MERGE_SHAPE',
    ),
  ),
  async (c) => {
    const { id, scope, name } = c.req.valid('param');
    const reservedAnswer = reservedScope(c, id, scope);
    if (reservedAnswer) return reservedAnswer;
    const { set } = c.req.valid('json');
    const actor = restActor(c);
    const lane = await requireSecretMerger({
      projectId: id,
      userId: actor.id,
      agency: actor.agency,
      scope,
      name,
      set,
    });
    if (lane === 'admin' && actor.agency === 'agent') {
      const ref = secretRefOf(scope, name);
      const denied = signInTierRefusal({
        projectId: id,
        read: await secretSignInTier(id, ref),
        what: ref,
        none: "no environment's testing profile names it",
        act: `setting its sign-in fields`,
        grantors: `${await adminsSaid(id)}, a person, with this same PATCH`,
      });
      if (denied) throw denied;
    }
    const bad = mergeSetRefusals(set);
    if (bad.length > 0) return refused(c, bad, 'CONFIG_REFUSED');
    const outcome = await mergeSecret({
      projectId: id,
      scope,
      name,
      set,
      actor: { id: actor.id, tokenId: actor.tokenId, agency: actor.agency },
      ...(lane === 'master' && {
        detail: { via: 'master-sign-in', keys: Object.keys(set).sort() },
      }),
    });
    if (!outcome.ok && 'refusals' in outcome) {
      return refused(c, outcome.refusals, 'CONFIG_REFUSED');
    }
    if (!outcome.ok && outcome.code === 'SECRET_NOT_FOUND') {
      throw new HTTPException(404, {
        message: `this project holds no secret ${secretRefOf(scope, name)} to merge into; GET /api/projects/${id}/variables lists the ones it holds, and PUT writes a new one`,
        cause: { code: 'SECRET_NOT_FOUND' },
      });
    }
    if (!outcome.ok) throw vaultUnset(outcome.code);
    return c.json({ ...secretView(outcome.secret), signIn: outcome.signIn });
  },
);
