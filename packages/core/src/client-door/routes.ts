import {
  type ClientSeatRefusalCode,
  clientAnswerRequestSchema,
  clientSeatGrantSchema,
  clientSettleRequestSchema,
} from '@forge/contracts/client-seat';
import { Hono } from 'hono';
import { z } from 'zod';
import { addSeat, holdsSeat, removeSeat, seatHolders } from '../client-seat/index.js';
import { fencedProjectIds } from '../credentials/pat-scope.js';
import { fenceReaches } from '../credentials/token-fence.js';
import { openClarificationsOf, reporterItems, reporterSettles } from '../feedback/index.js';
import { effectiveProjectRole } from '../lib/authz.js';
import { RefusalError, refuser } from '../lib/refusal.js';
import { type AuthVars, assertEmailVerified, requireAuth } from '../middleware/auth.js';
import { noQuery, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam, requiresSelf } from '../permissions/index.js';
import { accountIdByEmail, findProjectIdBySlug } from '../projects/index.js';
import { answerQuestion } from '../questions/index.js';
import { readClientHome, readSeatProjects } from './read.js';

// the seat is no membership, so these are the only doors its holder passes
const refuse = refuser<ClientSeatRefusalCode>('CLIENT_SEAT_REFUSED');

const SELF = requiresSelf(
  'only the projects the caller holds a client seat on, and on them only what the caller reported',
);

async function seatProject(slug: string, userId: string): Promise<string> {
  const projectId = await findProjectIdBySlug(slug);
  if (
    !projectId ||
    !fenceReaches(fencedProjectIds(), projectId) ||
    !(await holdsSeat(userId, projectId))
  ) {
    throw refuse(
      'CLIENT_SEAT_REQUIRED',
      `you hold no client seat on a project named ${slug}; GET /api/client/projects lists the ones you hold`,
      '/slug',
    );
  }
  return projectId;
}

const viewerOf = (c: { get(key: 'userId'): string; get(key: 'agency'): AuthVars['agency'] }) => {
  const agency = c.get('agency');
  if (!agency) throw new Error('client seat: a request reached its handler without an auth gate');
  return { userId: c.get('userId'), agency };
};

const itemParam = z.strictObject({ slug: z.string().min(1), id: z.uuid() });

export const clientSeatRoutes = new Hono<{ Variables: AuthVars }>();
clientSeatRoutes.use('/client/projects', requireAuth(), assertEmailVerified());
clientSeatRoutes.use('/client/projects/*', requireAuth(), assertEmailVerified());

clientSeatRoutes.get('/client/projects', SELF, noQuery, async (c) =>
  c.json(await readSeatProjects(c.get('userId'))),
);

clientSeatRoutes.get('/client/projects/:slug', SELF, noQuery, async (c) => {
  const viewer = viewerOf(c);
  const projectId = await seatProject(c.req.param('slug'), viewer.userId);
  return c.json(await readClientHome(projectId, viewer));
});

clientSeatRoutes.post(
  '/client/projects/:slug/requests/:id/verdict',
  SELF,
  zValidator('param', itemParam),
  zValidator('json', clientSettleRequestSchema),
  async (c) => {
    const viewer = viewerOf(c);
    const { slug, id } = c.req.valid('param');
    const body = c.req.valid('json');
    const projectId = await seatProject(slug, viewer.userId);
    const settled = await reporterSettles({
      projectId,
      id,
      actor: viewer,
      act: body.verdict === 'works' ? 'verified' : 'reopened',
      note: body.verdict === 'not_yet' ? body.note : undefined,
    });
    if (!settled.found) throw unknownItem(id);
    if (settled.refused.length) throw new RefusalError(settled.refused, 'CLIENT_SEAT_REFUSED');
    return c.json(await readClientHome(projectId, viewer));
  },
);

clientSeatRoutes.post(
  '/client/projects/:slug/questions/:id/answer',
  SELF,
  zValidator('param', itemParam),
  zValidator('json', clientAnswerRequestSchema),
  async (c) => {
    const viewer = viewerOf(c);
    const { slug, id } = c.req.valid('param');
    const { round, text } = c.req.valid('json');
    const projectId = await seatProject(slug, viewer.userId);
    const own = await reporterItems(projectId, viewer);
    const asked = await openClarificationsOf(own.filter((o) => o.filed).map((o) => o.summary.id));
    if (!asked.some((q) => q.id === id)) throw unknownItem(id);
    await answerQuestion({
      questionId: id,
      answer: { kind: 'text', text },
      round,
      by: viewer.userId,
      agency: viewer.agency,
      facts: { projectId, role: null, grants: [] },
      askedReporter: true,
      via: 'web',
    });
    return c.json(await readClientHome(projectId, viewer));
  },
);

const unknownItem = (id: string) =>
  refuse('CLIENT_SEAT_ITEM_UNKNOWN', `nothing of yours here has the id ${id}`, '/id');

clientSeatRoutes.use('/projects/:projectId/client-seats', requireAuth(), assertEmailVerified());
clientSeatRoutes.use('/projects/:projectId/client-seats/*', requireAuth(), assertEmailVerified());

const ADMINS = requiresOnParam('members.admin', 'projectId');

clientSeatRoutes.get('/projects/:projectId/client-seats', ADMINS, noQuery, async (c) =>
  c.json({ seats: await seatHolders(c.req.param('projectId')) }),
);

clientSeatRoutes.post(
  '/projects/:projectId/client-seats',
  ADMINS,
  zValidator('json', clientSeatGrantSchema),
  async (c) => {
    const projectId = c.req.param('projectId');
    const { email } = c.req.valid('json');
    const userId = await accountIdByEmail(email);
    if (!userId) {
      throw refuse(
        'CLIENT_SEAT_ACCOUNT_UNKNOWN',
        `no account signs in as ${email}; the person registers first`,
        '/email',
      );
    }
    const role = (await effectiveProjectRole(userId, projectId))?.role;
    if (role) {
      throw refuse(
        'CLIENT_SEAT_IS_MEMBER',
        `${email} already holds the ${role} role on this project and reads it whole; a client seat is for a person who holds none`,
        '/email',
      );
    }
    await addSeat(projectId, userId, c.get('userId'));
    return c.json({ seats: await seatHolders(projectId) }, 201);
  },
);

clientSeatRoutes.delete('/projects/:projectId/client-seats/:userId', ADMINS, noQuery, async (c) => {
  const projectId = c.req.param('projectId');
  const userId = c.req.param('userId');
  if (!z.uuid().safeParse(userId).success || !(await removeSeat(projectId, userId))) {
    throw refuse(
      'CLIENT_SEAT_NOT_FOUND',
      `no client seat for ${userId} on this project`,
      '/userId',
    );
  }
  return c.json({ seats: await seatHolders(projectId) });
});
