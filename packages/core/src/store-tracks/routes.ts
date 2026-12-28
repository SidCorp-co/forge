// The store tracks over REST (ISS-2341): a master reads what each mobile app is on in each store track,
// and writes one where a build moved, a release made outside Forge included. The write is the twin of a
// room agent's support.store_track (`mcp/twins.ts`): one judgement, one store, one card.

import { storeTrackWriteSchema } from '@forge/contracts/store-tracks';
import { Hono } from 'hono';
import { z } from 'zod';
import { RefusalError } from '../lib/refusal.js';
import { type AuthVars, assertEmailVerified, requireAuth } from '../middleware/auth.js';
import { invalid, noQuery, zValidator } from '../middleware/zod-validator.js';
import { requiresOnResolved } from '../permissions/index.js';
import { storeTrackRefusals } from './judge.js';
import { listStoreTracks, writeStoreTrack } from './store.js';

const projectParam = zValidator(
  'param',
  z.strictObject({ id: z.uuid() }),
  invalid('invalid path: /api/projects/<project id>/store-tracks'),
);

/** Under `/api/projects`: GET and PUT `/:id/store-tracks`. */
export const storeTrackRoutes = new Hono<{ Variables: AuthVars }>();
storeTrackRoutes.use('/:id/store-tracks', requireAuth(), assertEmailVerified());

storeTrackRoutes.get(
  '/:id/store-tracks',
  projectParam,
  requiresOnResolved('project.read', 'the project the path names'),
  noQuery,
  async (c) => c.json({ tracks: await listStoreTracks(c.req.valid('param').id) }),
);

storeTrackRoutes.put(
  '/:id/store-tracks',
  projectParam,
  requiresOnResolved('project.write', 'the project the path names'),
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
