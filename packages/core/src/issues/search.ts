// `GET /api/projects/:id/issues/search`: the issue list with its filters, its `q` the find door's issue
// filter (ISS-1256, `listIssues`'s `search`): the issues `POST /find` keeps for those words, in its
// order unless a `sort` is sent.

import { z } from 'zod';
import type { IssueStatus } from '../db/schema.js';
import { listResponse } from '../lib/pagination.js';
import { type AuthVars, assertEmailVerified, requireAuth } from '../middleware/auth.js';
import { gatedRoutes } from '../middleware/gated-routes.js';
import { badRequest, idParamSchema } from '../middleware/route-errors.js';
import { zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import { hydrateAgentSessionsForIssues } from './agent-sessions-hydrator.js';
import { hydrateCreatorsForIssues } from './creator.js';
import { withDeliveryHeads } from './delivery-head.js';
import { loadIssueDependencyEdgesForIssues } from './dependency-read.js';
import { activeIssuePrefix } from './issue-prefix-read.js';
import { listModulesForIssues } from './label-service.js';
import { serializeRestListRow } from './list-projection.js';
import { latestFailedJobByIssue, listIssues, sumCostByIssue } from './list-service.js';
import { pipelineHealthUnderived, safeHydratePipelineHealthForIssues } from './pipeline-health.js';
import { issueListFilterFields } from './request-schemas.js';
import { refuseLegacyStatusFields } from './status-input.js';

export type { IssueBuckets } from './list-service.js';
export type { IssueSort } from './sort.js';
export { issueSortValues } from './sort.js';

const searchQuerySchema = z
  .object({
    ...issueListFilterFields,
    q: z.string().trim().min(1).max(200).optional(),
    assignee: z.uuid().optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    offset: z.coerce.number().int().min(0).default(0),
    withCost: z.coerce.boolean().optional().default(false),
    withFailureInfo: z.coerce.boolean().optional().default(false),
    withPipelineHealth: z.coerce.boolean().optional().default(false),
    withBuckets: z.coerce.boolean().optional().default(false),
    withDependencies: z.coerce.boolean().optional().default(false),
    withModules: z.coerce.boolean().optional().default(false),
  })
  .strict();

export const searchRoutes = gatedRoutes<{ Variables: AuthVars }>(
  requireAuth(),
  assertEmailVerified(),
);

searchRoutes.get(
  '/:id/issues/search',
  zValidator('param', idParamSchema),
  requiresOnParam('project.read', 'id'),
  zValidator('query', searchQuerySchema, (r) => {
    if (!r.success) {
      refuseLegacyStatusFields(r.data, 'query', ['status', 'statusNot']);
    }
  }),
  async (c) => {
    const { id: projectId } = c.req.valid('param');
    const q = c.req.valid('query');

    const listed = await listIssues(
      projectId,
      { ...q, search: q.q, assigneeId: q.assignee, viewerId: c.get('userId') },
      q,
    );
    if (!listed.ok) throw badRequest({ [listed.field]: listed.message });
    const { rows, total, buckets } = listed;

    const searchPrefix = await activeIssuePrefix(projectId);
    const page: Record<string, unknown>[] = (await withDeliveryHeads(projectId, rows)).map((r) => ({
      ...serializeRestListRow(r, searchPrefix),
    }));
    const ids = page.map((r) => r.id as string);
    const none = Promise.resolve(null);
    const some = ids.length > 0;
    // each hydration reads the page's ids alone, so they are asked at once, not one after another (ISS-2304)
    const [costMap, failMap, healthMap, moduleMap, depMap, creatorMap, sessionMap] =
      await Promise.all([
        q.withCost && some ? sumCostByIssue(ids) : none,
        q.withFailureInfo && some ? latestFailedJobByIssue(ids) : none,
        q.withPipelineHealth && some ? safeHydratePipelineHealthForIssues(projectId, ids) : none,
        q.withModules && some ? listModulesForIssues(ids) : none,
        q.withDependencies && some ? loadIssueDependencyEdgesForIssues(ids, projectId) : none,
        some
          ? hydrateCreatorsForIssues(
              page.map((r) => ({
                id: r.id as string,
                createdById: r.createdById as string,
                createdByDeviceId: r.createdByDeviceId as string | null,
              })),
            )
          : none,
        q.withAgentSessions && some ? hydrateAgentSessionsForIssues(projectId, ids) : none,
      ]);
    const serialized = page.map((r) => {
      const id = r.id as string;
      const bucket = sessionMap?.get(id);
      return {
        ...r,
        ...(costMap ? { estimatedCost: costMap.get(id) ?? 0 } : {}),
        ...(failMap ? { failureInfo: failMap.get(id) ?? null } : {}),
        // ISS-1273 — `safeHydratePipelineHealthForIssues` answers an EMPTY map when the loader
        // throws, so this arm is reachable. `{ stage }` alone is the shape the issue was filed
        // against: the status column the caller already had, served back as computed health.
        ...(healthMap
          ? {
              pipelineHealth: healthMap.get(id) ?? pipelineHealthUnderived(r.status as IssueStatus),
            }
          : {}),
        ...(moduleMap ? { modules: moduleMap.get(id) ?? [] } : {}),
        ...(depMap ? { dependencies: depMap.get(id) ?? { outgoing: [], incoming: [] } } : {}),
        ...creatorMap?.get(id),
        ...(sessionMap
          ? { agentSessions: bucket?.agentSessions ?? [], agentStatus: bucket?.agentStatus ?? null }
          : {}),
      };
    });

    const withBuckets = <T>(env: T) => (buckets ? { ...env, buckets } : env);
    return c.json(withBuckets(listResponse(c, serialized, total, q)));
  },
);
