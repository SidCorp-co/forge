import {
  TEACHING_REASON_SHAPE,
  TEACHING_SLUG,
  TEACHING_SLUG_MAX,
  TEACHING_WRITE_SHAPE,
  type TeachingWrite,
  teachingReasonSchema,
  teachingWriteSchema,
} from '@forge/contracts/teaching';
import { type Context, Hono } from 'hono';
import { z } from 'zod';
import { type AuthVars, assertEmailVerified, requireAuth, restActor } from '../middleware/auth.js';
import { invalid, noQuery, strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresInstanceAdmin, requiresOnParam } from '../permissions/index.js';
import {
  activateTeaching,
  effectiveTeachingOf,
  PLATFORM_TIER,
  readTeachingSnapshot,
  resolveTeaching,
  rollbackTeaching,
  type Tier,
  teachingHistory,
  tiersOf,
  writeTeaching,
} from './teaching.js';

const slugSchema = z.string().min(1).max(TEACHING_SLUG_MAX).regex(TEACHING_SLUG);
const param = (shape: z.ZodRawShape) =>
  zValidator('param', z.object(shape), invalid('invalid path: the id is a uuid'));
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

type Params = { orgId?: string; id?: string; slug: string; snapshotId: string };
type Env = { Variables: AuthVars };
type Ctx<J = never> = Context<Env, string, { in: never; out: { param: Params; json: J } }>;

const writerOf = (c: Ctx<unknown>) => ({
  userId: c.get('userId'),
  agency: restActor(c).agency,
});

function handlersFor(tiersFor: (p: Params) => Promise<Tier[]>) {
  const tiers = (c: Ctx<unknown>) => tiersFor(c.req.valid('param'));
  return {
    list: async (c: Ctx) => {
      const held = await tiers(c);
      return c.json({
        effective: await effectiveTeachingOf(held),
        snapshots: await teachingHistory(held[held.length - 1] as Tier),
      });
    },
    read: async (c: Ctx) =>
      c.json(await resolveTeaching(await tiers(c), c.req.valid('param').slug)),
    snapshot: async (c: Ctx) => {
      const held = await tiers(c);
      return c.json(
        await readTeachingSnapshot(held[held.length - 1] as Tier, c.req.valid('param').snapshotId),
      );
    },
    write: async (c: Ctx<TeachingWrite>) =>
      c.json(
        await writeTeaching(
          await tiers(c),
          c.req.valid('param').slug,
          c.req.valid('json'),
          c.get('userId'),
        ),
      ),
    activate: async (c: Ctx) =>
      c.json(await activateTeaching(await tiers(c), c.req.valid('param').snapshotId, writerOf(c))),
    rollback: async (c: Ctx<{ reason: string }>) =>
      c.json(await rollbackTeaching(await tiers(c), writerOf(c), c.req.valid('json').reason)),
  };
}

const writeBody = strictBody(teachingWriteSchema, TEACHING_WRITE_SHAPE);
const reasonBody = strictBody(teachingReasonSchema, TEACHING_REASON_SHAPE);

const onPlatform = handlersFor(async () => [PLATFORM_TIER]);
const onOrg = handlersFor(async (p) => [
  PLATFORM_TIER,
  { orgId: p.orgId as string, projectId: null },
]);
const onProject = handlersFor((p) => tiersOf(p.id as string));

const INSTANCE_ADMIN = requiresInstanceAdmin(
  'the texts every project of this instance is taught from, owned by no project',
);
const ORG_ADMIN = requiresOnParam('org.admin', 'orgId');
const PROJECT_ADMIN = requiresOnParam('project.admin', 'id');
const signedIn = [requireAuth(), assertEmailVerified()] as const;
const orgShape = { orgId: z.uuid() };
const projectShape = { id: z.uuid() };

export const platformTeachingRoutes = new Hono<{ Variables: AuthVars }>();
platformTeachingRoutes.use('/teaching', ...signedIn);
platformTeachingRoutes.use('/teaching/*', ...signedIn);
platformTeachingRoutes.use('/teaching-snapshots/*', ...signedIn);
platformTeachingRoutes.get('/teaching', INSTANCE_ADMIN, noQuery, onPlatform.list);
platformTeachingRoutes.get(
  '/teaching/:slug',
  slugParam({}),
  INSTANCE_ADMIN,
  noQuery,
  onPlatform.read,
);
platformTeachingRoutes.put(
  '/teaching/:slug',
  slugParam({}),
  INSTANCE_ADMIN,
  writeBody,
  onPlatform.write,
);
platformTeachingRoutes.get(
  '/teaching-snapshots/:snapshotId',
  snapshotParam({}),
  INSTANCE_ADMIN,
  noQuery,
  onPlatform.snapshot,
);
platformTeachingRoutes.post(
  '/teaching-snapshots/:snapshotId/activate',
  snapshotParam({}),
  INSTANCE_ADMIN,
  noQuery,
  onPlatform.activate,
);
platformTeachingRoutes.post(
  '/teaching-snapshots/rollback',
  INSTANCE_ADMIN,
  reasonBody,
  onPlatform.rollback,
);

export const orgTeachingRoutes = new Hono<{ Variables: AuthVars }>();
orgTeachingRoutes.use('/:orgId/teaching', ...signedIn);
orgTeachingRoutes.use('/:orgId/teaching/*', ...signedIn);
orgTeachingRoutes.use('/:orgId/teaching-snapshots/*', ...signedIn);
orgTeachingRoutes.get('/:orgId/teaching', param(orgShape), ORG_ADMIN, noQuery, onOrg.list);
orgTeachingRoutes.get(
  '/:orgId/teaching/:slug',
  slugParam(orgShape),
  ORG_ADMIN,
  noQuery,
  onOrg.read,
);
orgTeachingRoutes.put(
  '/:orgId/teaching/:slug',
  slugParam(orgShape),
  ORG_ADMIN,
  writeBody,
  onOrg.write,
);
orgTeachingRoutes.get(
  '/:orgId/teaching-snapshots/:snapshotId',
  snapshotParam(orgShape),
  ORG_ADMIN,
  noQuery,
  onOrg.snapshot,
);
orgTeachingRoutes.post(
  '/:orgId/teaching-snapshots/:snapshotId/activate',
  snapshotParam(orgShape),
  ORG_ADMIN,
  noQuery,
  onOrg.activate,
);
orgTeachingRoutes.post(
  '/:orgId/teaching-snapshots/rollback',
  param(orgShape),
  ORG_ADMIN,
  reasonBody,
  onOrg.rollback,
);

export const projectTeachingRoutes = new Hono<{ Variables: AuthVars }>();
projectTeachingRoutes.use('/:id/teaching', ...signedIn);
projectTeachingRoutes.use('/:id/teaching/*', ...signedIn);
projectTeachingRoutes.use('/:id/teaching-snapshots/*', ...signedIn);
projectTeachingRoutes.get(
  '/:id/teaching',
  param(projectShape),
  PROJECT_ADMIN,
  noQuery,
  onProject.list,
);
projectTeachingRoutes.get(
  '/:id/teaching/:slug',
  slugParam(projectShape),
  PROJECT_ADMIN,
  noQuery,
  onProject.read,
);
projectTeachingRoutes.put(
  '/:id/teaching/:slug',
  slugParam(projectShape),
  PROJECT_ADMIN,
  writeBody,
  onProject.write,
);
projectTeachingRoutes.get(
  '/:id/teaching-snapshots/:snapshotId',
  snapshotParam(projectShape),
  PROJECT_ADMIN,
  noQuery,
  onProject.snapshot,
);
projectTeachingRoutes.post(
  '/:id/teaching-snapshots/:snapshotId/activate',
  snapshotParam(projectShape),
  PROJECT_ADMIN,
  noQuery,
  onProject.activate,
);
projectTeachingRoutes.post(
  '/:id/teaching-snapshots/rollback',
  param(projectShape),
  PROJECT_ADMIN,
  reasonBody,
  onProject.rollback,
);

export const teachingRoutes = new Hono<{ Variables: AuthVars }>();
teachingRoutes.route('/admin', platformTeachingRoutes);
teachingRoutes.route('/orgs', orgTeachingRoutes);
teachingRoutes.route('/projects', projectTeachingRoutes);
