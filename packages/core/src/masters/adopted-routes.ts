import type { AdoptedSessionsList } from '@forge/contracts/adopted-sessions';
import { Hono } from 'hono';
import { type AuthVars, assertEmailVerified, requireAuth } from '../middleware/auth.js';
import { noQuery } from '../middleware/zod-validator.js';
import { requiresSelf } from '../permissions/index.js';
import { listAdoptedSessions } from './adopted-sessions.js';

/**
 * The sessions the caller's own boxes watch and did not start (ISS-2384): each with its box, folder,
 * role, state, last activity and the command that opens it. Mounted at `/api`, so the route carries
 * its own guard.
 */
export const adoptedSessionRoutes = new Hono<{ Variables: AuthVars }>();

adoptedSessionRoutes.get(
  '/me/adopted-sessions',
  requireAuth(),
  assertEmailVerified(),
  requiresSelf("the sessions the caller's own boxes watch; another's boxes are not listed"),
  noQuery,
  async (c) => {
    const sessions = await listAdoptedSessions({ ownerId: c.get('userId') });
    return c.json({ sessions } satisfies AdoptedSessionsList);
  },
);
