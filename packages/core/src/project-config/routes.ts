import { type Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { z } from 'zod';
import { verifyDeviceCredential } from '../credentials/device-credential.js';
import { refused } from '../lib/refusal.js';
import { envelopeOf } from '../lib/write-envelope.js';
import { type AuthVars, assertEmailVerified, requireAuth, restActor } from '../middleware/auth.js';
import { parseBearerHeader } from '../middleware/bearer.js';
import { invalid, noQuery, zValidator } from '../middleware/zod-validator.js';
import { requiresByRule, requiresOnParam } from '../permissions/index.js';
import { listBindings, readBinding, removeBinding, writeBinding } from './bindings.js';
import { writeProjectConfig } from './config-acts.js';
import { buildEffectiveConfig } from './effective.js';
import {
  GATES_WRITE_SHAPE,
  gatesWriteSchema,
  readGateChanges,
  readGatesWithChanges,
  writeGates,
} from './gates.js';
import { withOwed } from './owed-slots.js';
import { recordProductionAct } from './production-acts.js';
import { requireProfileWriter } from './profile-writer.js';
import { profileValueDoor, secretValueDoor, secretValueElsewhere } from './secret-value-door.js';
import {
  deleteTestingProfile,
  type Held,
  listTestingProfiles,
  readConfigChanges,
  readPolicy,
  readProjectConfig,
  readTestingProfile,
  type WriteOutcome,
  writePolicy,
  writeTestingProfile,
} from './service.js';
import { checkOnProfile } from './shared-sign-in.js';
import { signInStandings } from './sign-in-standing.js';
import { profileSignInTier } from './sign-in-tier.js';
import { readTierView } from './tiers.js';

export const projectConfigRoutes = new Hono<{ Variables: AuthVars }>();

for (const path of [
  '/:id/config',
  '/:id/config/*',
  '/:id/policy',
  '/:id/testing-profiles',
  '/:id/testing-profiles/*',
  '/:id/bindings',
  '/:id/bindings/*',
  '/:id/gates',
  '/:id/gates/*',
  '/:id/tiers',
]) {
  projectConfigRoutes.use(path, requireAuth(), assertEmailVerified());
}

const NAME = /^[a-z][a-z0-9-]{0,62}$/;
const idParam = z.object({ id: z.uuid() });
const profileParam = z.object({ id: z.uuid(), profileId: z.string().regex(NAME) });
const bindingParam = z.object({ id: z.uuid(), bindingId: z.uuid() });

const paramOf = <T extends z.ZodType>(schema: T) =>
  zValidator(
    'param',
    schema,
    invalid(
      'invalid path: the project id is a uuid, and a profile id, secret scope or name matches ^[a-z][a-z0-9-]{0,62}$',
    ),
  );

const UNDECLARED = { declared: false as const, revision: null, document: null };

const serialise = <T>(held: Held<T>) => ({
  declared: true as const,
  revision: held.revision,
  document: held.document,
  updatedBy: held.updatedBy,
  updatedAt: held.updatedAt.toISOString(),
});

function answer<T>(c: Context, outcome: WriteOutcome<T>) {
  if (!outcome.ok) return refused(c, outcome.refusals, 'CONFIG_REFUSED');
  return c.json({
    ...serialise(outcome.held),
    created: outcome.created,
    ...(outcome.warnings ? { warnings: outcome.warnings } : {}),
  });
}

const READ = requiresOnParam('project.read', 'id');
const ADMIN = requiresOnParam('project.admin', 'id');
const PROFILE_WRITER = requiresByRule(
  'project-config/profile-writer.ts:requireProfileWriter',
  "project.admin, or outside strict the project's own master where every environment using the profile, and every credential it newly names, is of a tier its policy opens for configuring (ISS-2321 c14); every other write is refused by name",
  { permission: 'project.write', param: 'id' },
);

projectConfigRoutes.get('/:id/config', paramOf(idParam), READ, noQuery, async (c) => {
  const { id } = c.req.valid('param');
  const held = await readProjectConfig(id);
  return c.json(held ? serialise(held) : UNDECLARED);
});

projectConfigRoutes.get('/:id/config/changes', paramOf(idParam), READ, noQuery, async (c) => {
  const changes = await readConfigChanges(c.req.valid('param').id, 200);
  return c.json({ changes, returned: changes.length });
});

projectConfigRoutes.put(
  '/:id/config',
  paramOf(idParam),
  ADMIN,
  zValidator('json', z.unknown()),
  async (c) => {
    const { id } = c.req.valid('param');
    const userId = c.get('userId');
    const { baseRevision, document } = envelopeOf(c.req.valid('json'));
    return answer(
      c,
      await writeProjectConfig({
        projectId: id,
        userId,
        agency: restActor(c).agency,
        baseRevision,
        raw: document,
      }),
    );
  },
);

projectConfigRoutes.get('/:id/gates', paramOf(idParam), READ, noQuery, async (c) => {
  return c.json(await readGatesWithChanges(c.req.valid('param').id));
});

projectConfigRoutes.put(
  '/:id/gates',
  paramOf(idParam),
  ADMIN,
  zValidator('json', gatesWriteSchema, invalid(`invalid gates write: ${GATES_WRITE_SHAPE}`)),
  async (c) => {
    const { id } = c.req.valid('param');
    const userId = c.get('userId');
    const body = c.req.valid('json');
    const outcome = await writeGates({ projectId: id, userId, ...body });
    if (!outcome.ok) return refused(c, outcome.refusals, 'GATES_REFUSED');
    return c.json(await readGatesWithChanges(id));
  },
);

projectConfigRoutes.get('/:id/tiers', paramOf(idParam), READ, noQuery, async (c) => {
  return c.json(await readTierView(c.req.valid('param').id));
});

projectConfigRoutes.get('/:id/gates/changes', paramOf(idParam), READ, noQuery, async (c) => {
  const { id } = c.req.valid('param');
  const changes = await readGateChanges(id, 200);
  return c.json({ changes, returned: changes.length });
});

async function callingBox(c: Context<{ Variables: AuthVars }>) {
  const presented = parseBearerHeader(c);
  if (c.get('principal') !== 'pat' || presented.kind !== 'token') return null;
  return verifyDeviceCredential(presented.token);
}

async function callingDevice(c: Context<{ Variables: AuthVars }>): Promise<string | null> {
  return (await callingBox(c))?.id ?? null;
}

/** The runner version of the box calling, null where no box calls (FB-1680). */
async function callingRunner(c: Context<{ Variables: AuthVars }>): Promise<string | null> {
  return (await callingBox(c))?.agentVersion ?? null;
}

projectConfigRoutes.get('/:id/config/effective', paramOf(idParam), READ, noQuery, async (c) => {
  const { id } = c.req.valid('param');
  return c.json(await buildEffectiveConfig({ projectId: id, deviceId: await callingDevice(c) }));
});

projectConfigRoutes.get('/:id/policy', paramOf(idParam), READ, noQuery, async (c) => {
  const { id } = c.req.valid('param');
  const held = await readPolicy(id);
  return c.json(held ? serialise(held) : UNDECLARED);
});

projectConfigRoutes.put(
  '/:id/policy',
  paramOf(idParam),
  ADMIN,
  zValidator('json', z.unknown()),
  async (c) => {
    const { id } = c.req.valid('param');
    const userId = c.get('userId');
    const { baseRevision, document } = envelopeOf(c.req.valid('json'));
    return answer(c, await writePolicy({ projectId: id, userId, baseRevision, raw: document }));
  },
);

projectConfigRoutes.get('/:id/testing-profiles', paramOf(idParam), READ, noQuery, async (c) => {
  const { id } = c.req.valid('param');
  const profiles = await listTestingProfiles(id);
  const standings = await withOwed(id, profiles, await signInStandings(id, profiles));
  const runner = await callingRunner(c);
  return c.json({
    profiles: profiles.map((p) => ({
      profileId: p.profileId,
      ...serialise(p),
      valueDoor: profileValueDoor(p.profileId, p.document, runner),
      signIn: standings.get(p.profileId),
    })),
    returned: profiles.length,
  });
});

projectConfigRoutes.get(
  '/:id/testing-profiles/:profileId',
  paramOf(profileParam),
  READ,
  noQuery,
  async (c) => {
    const { id, profileId } = c.req.valid('param');
    const held = await readTestingProfile(id, profileId);
    if (!held) return c.json(UNDECLARED);
    // whether each actor's stored secret signed in when it was written (ISS-937, `secret-write.ts`)
    const one = [{ profileId, document: held.document }];
    const standings = await withOwed(id, one, await signInStandings(id, one));
    return c.json({
      ...serialise(held),
      valueDoor: profileValueDoor(profileId, held.document, await callingRunner(c)),
      signIn: standings.get(profileId),
    });
  },
);

// a value guessed under a profile (`/secrets`, `/credentials`, `/resolve`) is refused naming the door
projectConfigRoutes.get(
  '/:id/testing-profiles/:profileId/:part',
  paramOf(profileParam.extend({ part: z.string().regex(NAME) })),
  READ,
  noQuery,
  async (c) => {
    const { id, profileId, part } = c.req.valid('param');
    const held = await readTestingProfile(id, profileId);
    const door = held
      ? profileValueDoor(profileId, held.document).route
      : secretValueDoor(profileId, 'actor=<actor>');
    throw secretValueElsewhere(
      `GET /api/projects/${id}/testing-profiles/${profileId}/${part}`,
      door,
    );
  },
);

projectConfigRoutes.put(
  '/:id/testing-profiles/:profileId',
  paramOf(profileParam),
  PROFILE_WRITER,
  zValidator('json', z.unknown()),
  async (c) => {
    const { id, profileId } = c.req.valid('param');
    const userId = c.get('userId');
    const { baseRevision, document } = envelopeOf(c.req.valid('json'));
    const { agency, tokenId } = restActor(c);
    const guard = await requireProfileWriter({ projectId: id, profileId, userId, agency });
    const written = await writeTestingProfile({
      projectId: id,
      profileId,
      userId,
      baseRevision,
      raw: document,
      guard,
    });
    await checkOnProfile(id, written, { userId, tokenId, agency });
    return answer(c, written);
  },
);

projectConfigRoutes.delete(
  '/:id/testing-profiles/:profileId',
  paramOf(profileParam),
  ADMIN,
  async (c) => {
    const { id, profileId } = c.req.valid('param');
    const { tier } = await profileSignInTier(id, profileId);
    const outcome = await deleteTestingProfile(id, profileId);
    if (outcome.ok) {
      await recordProductionAct({
        projectId: id,
        tier,
        act: 'configure',
        door: 'testing-profile.delete',
        resource: { kind: 'testing-profile', name: profileId },
        agency: restActor(c).agency,
      });
      return c.json({ deleted: true, profileId });
    }
    if (outcome.notFound) {
      throw new HTTPException(404, {
        message: `testing profile "${profileId}" is not declared on this project`,
        cause: { code: 'TESTING_PROFILE_NOT_FOUND' },
      });
    }
    return refused(c, outcome.refusals, 'CONFIG_REFUSED');
  },
);

projectConfigRoutes.get('/:id/bindings', paramOf(idParam), READ, noQuery, async (c) => {
  const { id } = c.req.valid('param');
  const { held, unrepresentable } = await listBindings(id);
  return c.json({
    bindings: held.map((h) => ({ declared: true as const, ...h })),
    unrepresentable,
    returned: held.length,
  });
});

projectConfigRoutes.get(
  '/:id/bindings/:bindingId',
  paramOf(bindingParam),
  READ,
  noQuery,
  async (c) => {
    const { id, bindingId } = c.req.valid('param');
    const read = await readBinding(id, bindingId);
    if (!read) return c.json(UNDECLARED);
    if (!read.ok) {
      return refused(
        c,
        [
          {
            code: 'BINDING_NOT_REPRESENTABLE',
            path: '',
            detail: `binding ${bindingId} has no binding-document form: ${read.unrepresentable}`,
          },
        ],
        'CONFIG_REFUSED',
      );
    }
    return c.json({ declared: true as const, ...read.held });
  },
);

projectConfigRoutes.put(
  '/:id/bindings/:bindingId',
  paramOf(bindingParam),
  ADMIN,
  zValidator('json', z.unknown()),
  async (c) => {
    const { id, bindingId } = c.req.valid('param');
    const userId = c.get('userId');
    const { baseRevision, document } = envelopeOf(c.req.valid('json'));
    const outcome = await writeBinding({
      projectId: id,
      bindingId,
      userId,
      baseRevision,
      raw: document,
    });
    if (!outcome.ok) return refused(c, outcome.refusals, 'CONFIG_REFUSED');
    return c.json({
      declared: true as const,
      ...outcome.held,
      created: outcome.created,
      effects: outcome.effects,
    });
  },
);

const removeBody = z.strictObject({ baseRevision: z.number().int().positive() });

projectConfigRoutes.delete(
  '/:id/bindings/:bindingId',
  paramOf(bindingParam),
  ADMIN,
  zValidator('json', z.unknown()),
  async (c) => {
    const { id, bindingId } = c.req.valid('param');
    const body = removeBody.safeParse(c.req.valid('json'));
    if (!body.success) {
      throw new HTTPException(400, {
        message:
          'a binding is switched off with { "baseRevision": <the revision it was read at> }, and nothing else',
        cause: { code: 'CONFIG_WRITE_SHAPE' },
      });
    }
    const outcome = await removeBinding({
      projectId: id,
      bindingId,
      baseRevision: body.data.baseRevision,
    });
    if (outcome.ok)
      return c.json({ removed: true as const, bindingId, revision: outcome.revision });
    if ('notFound' in outcome) {
      throw new HTTPException(404, {
        message: `binding ${bindingId} is not a binding of this project`,
        cause: { code: 'NOT_FOUND' },
      });
    }
    return refused(c, outcome.refusals, 'CONFIG_REFUSED');
  },
);

export { contentLanguageRoutes } from './content-language-routes.js';
export { environmentStateRoutes } from './environment-state-routes.js';
export { orgSecretRoutes } from './org-secret-routes.js';
export { reviewRunRoutes } from './review-run-routes.js';
export { projectConfigSchemaRoutes } from './schema-routes.js';
export { projectSecretRoutes } from './secret-routes.js';
export { jobTestingSecretsRoutes } from './testing-secrets-routes.js';
export {
  jobVariableRoutes,
  variableRoutes,
} from './variables-routes.js';
