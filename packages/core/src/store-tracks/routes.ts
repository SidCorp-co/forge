// The store tracks over REST (ISS-2341): the PUT is the twin of support.store_track (`mcp/twins.ts`).

import { storeTrackWriteSchema } from '@forge/contracts/store-tracks';
import { Hono } from 'hono';
import { z } from 'zod';
import { RefusalError } from '../lib/refusal.js';
import { type AuthVars, assertEmailVerified, requireAuth } from '../middleware/auth.js';
import { invalid, noQuery, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import { storeTrackRefusals } from './judge.js';
import { listStoreTracks, writeStoreTrack } from './store.js';

const projectParam = zValidator(
  'param',
  z.strictObject({ id: z.uuid() }),
  invalid('invalid path: /api/projects/<project id>/store-tracks'),
);

export const storeTrackRoutes = new Hono<{ Variables: AuthVars }>();
storeTrackRoutes.use('/:id/store-tracks', requireAuth(), assertEmailVerified());

storeTrackRoutes.get(
  '/:id/store-tracks',
  projectParam,
  requiresOnParam('project.read', 'id'),
  noQuery,
  async (c) => c.json({ tracks: await listStoreTracks(c.req.valid('param').id) }),
);

storeTrackRoutes.put(
  '/:id/store-tracks',
  projectParam,
  requiresOnParam('project.write', 'id'),
  zValidator('json', storeTrackWriteSchema, (r) => {
    if (!r.success) {
      const refusals = storeTrackRefusals(r.error.issues, r.data);
      throw new RefusalError(refusals, 'BAD_REQUEST', refusals.map((x) => x.detail).join(' '));
    }
  }),
  async (c) =>
    c.json(
      await writeStoreTrack(c.req.valid('param').id, c.req.valid('json'), {
        via: 'rest',
        userId: c.get('userId') ?? null,
      }),
    ),
);
