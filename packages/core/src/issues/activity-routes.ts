import { Hono } from 'hono';
import { z } from 'zod';
import { type AuthVars, assertEmailVerified, requireAuth } from '../middleware/auth.js';
import { gatedRoutes } from '../middleware/gated-routes.js';
import { idParamSchema } from '../middleware/route-errors.js';
import { noQuery, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam, requiresOnResolved } from '../permissions/index.js';
import { type ActivityRow, listIssueActivity, listProjectActivity } from './activity-read.js';
import { attachRuns } from './activity-runs.js';
import { type ActorRef, type ActorType, actorKey, type ResolvedActor } from './actor-identity.js';
import { resolveActors } from './actor-resolution.js';
import {
  ISSUE_PROJECT,
  issueRouteIdParamSchema,
  projectScopeQuerySchema,
  resolveIssueRouteRef,
} from './issue-route-ref.js';
import { staleIssuesOf } from './stale.js';

const ACTIVITY_TYPES = ['issue', 'comment', 'member', 'variable'] as const;

const activityQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).default(50),
    before: z.coerce.date().optional(),
    type: z.enum(ACTIVITY_TYPES).optional(),
  })
  .strict();

const perIssueQuerySchema = activityQuerySchema.omit({ type: true }).extend({
  projectId: projectScopeQuerySchema.shape.projectId,
});

type ActivityRowWithActor = ActivityRow & { actor: ResolvedActor | null; run: string | null };

function isAgentForRow(row: ActivityRow, resolved: ResolvedActor): boolean {
  return row.actorAgency === 'agent' || resolved.isAgent;
}

async function attachActors(read: ActivityRow[]): Promise<ActivityRowWithActor[]> {
  const rows = await attachRuns(read);
  const refs: ActorRef[] = [];
  for (const r of rows) {
    if ((r.actorType === 'user' || r.actorType === 'device') && r.actorId) {
      refs.push({ type: r.actorType as ActorType, id: r.actorId });
    }
  }
  const resolved = await resolveActors(refs);
  return rows.map((r) => {
    const base =
      (r.actorType === 'user' || r.actorType === 'device') && r.actorId
        ? (resolved.get(actorKey(r.actorType as ActorType, r.actorId)) ?? null)
        : null;
    return { ...r, actor: base ? { ...base, isAgent: isAgentForRow(r, base) } : null };
  });
}

function envelope(rows: ActivityRowWithActor[], limit: number) {
  const last = rows.at(-1);
  return {
    items: rows,
    nextBefore: rows.length === limit && last ? last.createdAt.toISOString() : null,
  };
}

export const issueActivityRoutes = new Hono<{ Variables: AuthVars }>();
issueActivityRoutes.use('*', requireAuth(), assertEmailVerified());

issueActivityRoutes.get(
  '/:id/activity',
  zValidator('param', issueRouteIdParamSchema),
  requiresOnResolved('project.read', ISSUE_PROJECT),
  zValidator('query', perIssueQuerySchema),
  async (c) => {
    const { id: rawId } = c.req.valid('param');
    const { limit, before, projectId: projectIdQuery } = c.req.valid('query');
    const userId = c.get('userId');

    const issue = await resolveIssueRouteRef(rawId, projectIdQuery, userId);
    const issueId = issue.id;

    const rows = await listIssueActivity(issueId, limit, before);
    const withActors = await attachActors(rows);
    return c.json(envelope(withActors, limit));
  },
);
// ISS-96 — kernel evidence is kept as written for as long as its issue is: the activity

export const projectActivityRoutes = gatedRoutes<{ Variables: AuthVars }>(
  requireAuth(),
  assertEmailVerified(),
);

projectActivityRoutes.get(
  '/:id/activity',
  zValidator('param', idParamSchema),
  requiresOnParam('project.read', 'id'),
  zValidator('query', activityQuerySchema),
  async (c) => {
    const { id: projectId } = c.req.valid('param');
    const { limit, before, type } = c.req.valid('query');

    const rows = await listProjectActivity(projectId, limit, before, type);
    const withActors = await attachActors(rows);
    return c.json(envelope(withActors, limit));
  },
);

// REQ-130 BC-1: the project's unblocked work that sat past 12 hours, with the hours and its holder.
projectActivityRoutes.get(
  '/:id/issues/stale',
  zValidator('param', idParamSchema),
  requiresOnParam('project.read', 'id'),
  noQuery,
  async (c) => {
    const { id: projectId } = c.req.valid('param');
    return c.json({ items: await staleIssuesOf(projectId) });
  },
);
