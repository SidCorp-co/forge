import { z } from 'zod';
import { type AuthVars, assertEmailVerified, requireAuth, restActor } from '../middleware/auth.js';
import { gatedRoutes } from '../middleware/gated-routes.js';
import { zValidator } from '../middleware/zod-validator.js';
import { requiresOnResolved } from '../permissions/index.js';
import { requireReleaseActAs } from './cut-as.js';
import { makeReleaseTag } from './release-tag-door.js';

const projectParamSchema = z.object({ projectId: z.uuid() });

export const releaseTagRoutes = gatedRoutes<{ Variables: AuthVars }>(
  requireAuth(),
  assertEmailVerified(),
);

const releaseTagBodySchema = z
  .object({
    /** The release the deploy ships, `1.144.0` or `v1.144.0`; its tag is `v<version>`. */
    version: z.string().trim().min(1).max(100),
    /** The whole commit the deploy builds, which must stand on the branch the project deploys from. */
    commit: z.string().trim().min(1).max(100),
  })
  .strict();

// ISS-1986 — a project deployed outside Forge owes its server door's deploy a release tag before any
// record exists; this puts it on a landed commit through the source host binding, or verifies it.
// REQ-169 — any other project names a release Forge recorded shipped, and its missing tag is backfilled.
releaseTagRoutes.post(
  '/:projectId/release-tags',
  zValidator('param', projectParamSchema),
  requiresOnResolved(
    'project.admin',
    'the project `:projectId` names; outside strict its master holds the act too (REQ-79 r6 BC-17)',
  ),
  zValidator('json', releaseTagBodySchema),
  async (c) => {
    const { projectId } = c.req.valid('param');
    await requireReleaseActAs(
      projectId,
      c.get('userId'),
      restActor(c).agency,
      'making a release tag',
    );
    const userId = c.get('userId');
    return c.json(await makeReleaseTag({ projectId, userId, ...c.req.valid('json') }), 201);
  },
);
