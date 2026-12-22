import {
  TEACHING_REASON_SHAPE,
  TEACHING_SLUG,
  TEACHING_SLUG_MAX,
  TEACHING_WRITE_SHAPE,
  teachingReasonSchema,
  teachingWriteSchema,
} from '@forge/contracts/teaching';
import { type Context, Hono, type MiddlewareHandler } from 'hono';
import { z } from 'zod';
import { type AuthVars, assertEmailVerified, requireAuth } from '../middleware/auth.js';
import { invalid, noQuery, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresInstanceAdmin, requiresOnParam } from '../permissions/index.js';
import {
  activateTeaching,
  effectiveTeachingOf,
  PLATFORM_TIER,
  resolveTeaching,
  rollbackTeaching,
  type Tier,
  teachingHistory,
  tiersOf,
  writeTeaching,
} from './teaching.js';

const slugSchema = z.string().min(1).max(TEACHING_SLUG_MAX).regex(TEACHING_SLUG);
const slugParam = (shape: z.ZodRawShape) =>
  zValidator(
    'param',
    z.object({ ...shape, slug: slugSchema }),
    invalid(`invalid path: the slug is kebab-case, 1-${TEACHING_SLUG_MAX} characters`),
  );
const snapshotParam = (shape: z.ZodRawShape) =>
  zValidator(
    'param',
    z.object({ ...shape, snapshotId: z.uuid() }),
    invalid('invalid path: the snapshot id is a uuid'),
  );
const baseParam = (shape: z.ZodRawShape) =>
  zValidator('param', z.object(shape), invalid('invalid path: the id is a uuid'));

type Param = { orgId?: string; id?: string };
type Reach = {
  prefix: string;
  shape: z.ZodRawShape;
  tiers: (p: Param) => Promise<Tier[]>;
  guard: MiddlewareHandler;
};

function teachingRoutesFor(reach: Reach) {
  const routes = new Hono<{ Variables: AuthVars }>();
  const { prefix } = reach;
  routes.use(`${prefix}/teaching`, requireAuth(), assertEmailVerified());
  routes.use(`${prefix}/teaching/*`, requireAuth(), assertEmailVerified());
  routes.use(`${prefix}/teaching-snapshots/*`, requireAuth(), assertEmailVerified());
  const params = (c: Context) =>
    (
      c.req as unknown as { valid: (k: 'param') => Param & { slug: string; snapshotId: string } }
    ).valid('param');
  const tiersOf_ = (c: Context) => reach.tiers(params(c));

  routes.get(`${prefix}/teaching`, baseParam(reach.shape), reach.guard, noQuery, async (c) => {
    const tiers = await tiersOf_(c);
    const tier = tiers[tiers.length - 1] as Tier;
    return c.json({
      effective: await effectiveTeachingOf(tiers),
      snapshots: await teachingHistory(tier),
    });
  });

  routes.get(`${prefix}/teaching/:slug`, slugParam(reach.shape), reach.guard, noQuery, async (c) =>
    c.json(await resolveTeaching(await tiersOf_(c), params(c).slug)),
  );

  routes.put(
    `${prefix}/teaching/:slug`,
    slugParam(reach.shape),
    reach.guard,
    strictBody(teachingWriteSchema, TEACHING_WRITE_SHAPE),
    async (c) =>
      c.json(
        await writeTeaching(
          await tiersOf_(c),
          params(c).slug,
          c.req.valid('json'),
          c.get('userId'),
        ),
      ),
  );

  routes.post(
    `${prefix}/teaching-snapshots/:snapshotId/activate`,
    snapshotParam(reach.shape),
    reach.guard,
    noQuery,
    async (c) =>
      c.json(await activateTeaching(await tiersOf_(c), params(c).snapshotId, c.get('userId'))),
  );

  routes.post(
    `${prefix}/teaching-snapshots/rollback`,
    baseParam(reach.shape),
    reach.guard,
    strictBody(teachingReasonSchema, TEACHING_REASON_SHAPE),
    async (c) =>
      c.json(
        await rollbackTeaching(await tiersOf_(c), c.get('userId'), c.req.valid('json').reason),
      ),
  );
  return routes;
}

export const platformTeachingRoutes = teachingRoutesFor({
  prefix: '',
  shape: {},
  tiers: async () => [PLATFORM_TIER],
  guard: requiresInstanceAdmin(
    'the texts every project of this instance is taught from, owned by no project',
  ),
});

export const orgTeachingRoutes = teachingRoutesFor({
  prefix: '/:orgId',
  shape: { orgId: z.uuid() },
  tiers: async (p) => [PLATFORM_TIER, { orgId: p.orgId as string, projectId: null }],
  guard: requiresOnParam('org.admin', 'orgId'),
});

export const projectTeachingRoutes = teachingRoutesFor({
  prefix: '/:id',
  shape: { id: z.uuid() },
  tiers: (p) => tiersOf(p.id as string),
  guard: requiresOnParam('project.admin', 'id'),
});

export const teachingRoutes = new Hono<{ Variables: AuthVars }>();
teachingRoutes.route('/admin', platformTeachingRoutes);
teachingRoutes.route('/orgs', orgTeachingRoutes);
teachingRoutes.route('/projects', projectTeachingRoutes);
