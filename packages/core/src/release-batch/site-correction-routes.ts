import { REASON_PARAGRAPH_MAX } from '@forge/contracts/comments';
import { z } from 'zod';
import { type AuthVars, assertEmailVerified, requireAuth, restActor } from '../middleware/auth.js';
import { gatedRoutes } from '../middleware/gated-routes.js';
import { zValidator } from '../middleware/zod-validator.js';
import { requireReleaseActAs } from './cut-as.js';
import { SETTLES_BY_MASTER_ACT } from './declarations.js';
import { recordSiteCorrection } from './site-corrections.js';

export const siteCorrectionRoutes = gatedRoutes<{ Variables: AuthVars }>(
  requireAuth(),
  assertEmailVerified(),
);

// reason and evidence are checked by the door, so each missing one is refused by its own name
const siteCorrectionBodySchema = z
  .object({
    site: z.string().trim().min(1).max(100),
    live: z.boolean(),
    reason: z.string().max(REASON_PARAGRAPH_MAX).optional(),
    evidence: z.string().max(2_000).optional(),
    waitsOn: z.string().trim().min(1).max(200).optional(),
    issueIds: z.array(z.uuid()).max(200).optional(),
  })
  .strict();

// ISS-2276 c16-c20 (ISS-2224): a shipped release one declared site of which never went live, recorded
// with why and on what evidence beside the original record, and restored once that site serves it.
siteCorrectionRoutes.post(
  '/:projectId/releases/:version/site-corrections',
  zValidator('param', z.object({ projectId: z.uuid(), version: z.string().min(1).max(40) })),
  SETTLES_BY_MASTER_ACT,
  zValidator('json', siteCorrectionBodySchema),
  async (c) => {
    const { projectId, version } = c.req.valid('param');
    await requireReleaseActAs(
      projectId,
      c.get('userId'),
      restActor(c).agency,
      "correcting a shipped release's sites",
    );
    const body = c.req.valid('json');
    return c.json(
      await recordSiteCorrection({ projectId, version, userId: c.get('userId'), body }),
      201,
    );
  },
);
