// A sensitive value named `secret://<scope>/<name>` is written at the variables door (ISS-2321):
// PUT stores it, PATCH merges the sign-in keys into the object it holds. A testing profile's actor
// secret is tried at the environment naming that profile before it is kept (ISS-937,
// `secret-write.ts`); `signIn` says which. Neither answer carries the value.

import { secretRefOf } from '@forge/contracts/project-config';
import { SUPPORT_OWNER_CREDENTIAL_SCOPE } from '@forge/contracts/support';
import { type Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { VARIABLE_SECRET_SCOPE } from '../db/schema-project-variables.js';
import { refused } from '../lib/refusal.js';
import { type AuthVars, restActor } from '../middleware/auth.js';
import { invalid, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import {
  MERGEABLE_SECRET_KEYS,
  mergeSecret,
  mergeSetRefusals,
  writeSecret,
} from './secret-write.js';
import { SECRET_VALUE_MAX } from './service.js';
import { requireAgentTier } from './tiers.js';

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
// the keys in `set` are judged by name in the handler (`mergeSetRefusals`), never echoed
const mergeBody = z.strictObject({ set: z.record(z.string(), z.unknown()) });
const ADMIN = requiresOnParam('project.admin', 'id');

const secretView = (s: { ref: string; scope: string; name: string; updatedAt: Date }) => ({
  ref: s.ref,
  scope: s.scope,
  name: s.name,
  updatedAt: s.updatedAt.toISOString(),
});

const reserved = (detail: string) => [
  { code: 'SECRET_SCOPE_RESERVED' as const, path: '/scope', detail },
];

/** The owner's credential for a product is kept at its own door, which checks its shape (ISS-1013). */
const ownerScopeSays = (id: string, done: 'written' | 'removed') =>
  `\`${SUPPORT_OWNER_CREDENTIAL_SCOPE}\` holds the owner's credential a support room acts in a product with, and it is ${done} only at ${done === 'written' ? 'PUT' : 'DELETE'} /api/projects/${id}/support/owner-credentials/<support-api binding id>.`;


/** The scopes no secret door writes, refused naming the door that does; null for any other. */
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

// a testing profile's actor secret is tried at the environment naming that profile before it is
// kept: refused SECRET_DOES_NOT_SIGN_IN where the environment answers no session, stored and
// flagged on the profile where it cannot answer (ISS-937, `secret-write.ts`); `signIn` says which
variableSecretRoutes.put(
  '/:id/variables/secrets/:scope/:name',
  secretParam,
  ADMIN,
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
    await requireAgentTier(
      id,
      restActor(c).agency,
      { kind: 'secret', name },
      'configure',
      'a project admin who is a person',
      'A person writes this secret, or declares it in a tier the project lets an agent configure (`declared` in the `tier-policy` text, PUT /api/projects/:id/teaching/tier-policy).',
    );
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

// a stored secret gains keys without its value being read or retyped (ISS-1140): core merges `set`
// (`loginRoute`, `loginBody`, `tokenPath`, `signInOrigin`, `storageKey`, `storage`, `storageOrigin`; ISS-1140, ISS-1141,
// ISS-1145, ISS-1146, ISS-1576) into the JSON object it holds, then writes and checks it as the PUT does,
// answering what the PUT answers and never the value, its keys' values or its length
variableSecretRoutes.patch(
  '/:id/variables/secrets/:scope/:name',
  secretParam,
  ADMIN,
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
    await requireAgentTier(
      id,
      restActor(c).agency,
      { kind: 'secret', name },
      'configure',
      'a project admin who is a person',
      'A person writes this secret, or declares it in a tier the project lets an agent configure (`declared` in the `tier-policy` text, PUT /api/projects/:id/teaching/tier-policy).',
    );
    const { set } = c.req.valid('json');
    const bad = mergeSetRefusals(set);
    if (bad.length > 0) return refused(c, bad, 'CONFIG_REFUSED');
    const actor = restActor(c);
    const outcome = await mergeSecret({
      projectId: id,
      scope,
      name,
      set,
      actor: { id: actor.id, tokenId: actor.tokenId, agency: actor.agency },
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
