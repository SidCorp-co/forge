// The issue routes under a project: create, look up by display id, list, and the caller's lease seat.

import type { LeaseSeat } from '@forge/contracts/issues';
import { currentPatScope } from '../credentials/pat-scope.js';
import { db } from '../db/client.js';
import type { IssueStatus } from '../db/schema.js';
import { egressForRequest } from '../lib/data-egress.js';
import { listResponse } from '../lib/pagination.js';
import { type AuthVars, assertEmailVerified, requireAuth, restActor } from '../middleware/auth.js';
import { gatedRoutes } from '../middleware/gated-routes.js';
import { badRequest, idParamSchema } from '../middleware/route-errors.js';
import { noQuery, zValidator } from '../middleware/zod-validator.js';
import { requiresOnParam } from '../permissions/index.js';
import { hydrateAgentSessionsForIssues } from './agent-sessions-hydrator.js';
import { callerBoxOf } from './caller-box.js';
import { carriageOfIssue } from './carriage.js';
import { acceptedMissedOf } from './close-accepted-missed.js';
import { contractWaitHoldOf } from './contract-waits.js';
import { createIssue } from './create-service.js';
import { hydrateCreatorsForIssues } from './creator.js';
import { servedCriteriaText } from './criteria/served-text.js';
import { deliveryHeads, withDeliveryHead, withDeliveryHeads } from './delivery-head.js';
import { loadIssueRelations } from './dependency-read.js';
import { serializeIssue } from './detail-projection.js';
import { dropUndoStanding } from './drop-undo.js';
import { activeIssuePrefix } from './issue-prefix-read.js';
import { assertAssigneeIsMember, toHttpCreateError } from './issue-write-refusals.js';
import { listIssueLabels } from './label-service.js';
import { readLandingShape } from './landing-evidence.js';
import { writerSeats } from './lease-holder.js';
import { serializeRestListRow } from './list-projection.js';
import { listIssues } from './list-service.js';
import { liveReachForIssue } from './live-reach-read.js';
import { markSaidOf } from './mark-said.js';
import { markedCommitsOf } from './mark-trail.js';
import { issuePatternsOf } from './patterns.js';
import { pipelineHealthUnderived, safeHydratePipelineHealthForIssues } from './pipeline-health.js';
import {
  buildsWorkflowOf,
  fireOfCaller,
  landedRecordOf,
  lessonsForCase,
  proposesWorkflowsOf,
  releaseHoldsOf,
  requirementOfIssue,
  shippedReleaseOf,
} from './ports.js';
import type { IssueRow } from './read-service.js';
import { issueCreateSchema, issueFiltersSchema } from './request-schemas.js';
import { withheldAmong } from './standing-withheld-read.js';
import { refuseLegacyStatusFields } from './status-input.js';
import { userVisibleShareOf } from './user-visible-share.js';

/** The one issue the detail page reads, whichever door it was resolved through. */
export async function issueDetailOf(issue: IssueRow) {
  const serialized = serializeIssue(
    issue,
    await activeIssuePrefix(issue.projectId),
    await readLandingShape(issue.projectId),
  );
  const healthMap = await safeHydratePipelineHealthForIssues(issue.projectId, [issue.id]);
  const creatorMap = await hydrateCreatorsForIssues([issue]);
  const heads = await deliveryHeads(issue.projectId, [issue.id]);
  return {
    ...serialized,
    // the rows rendered where the stored text cannot be read as them (ISS-1378)
    acceptanceCriteria: await servedCriteriaText(issue.id, issue.acceptanceCriteria),
    workState: withDeliveryHead(issue.id, serialized.workState, heads),
    ...creatorMap.get(issue.id),
    pipelineHealth: healthMap.get(issue.id) ?? pipelineHealthUnderived(issue.status),
    liveReach: await liveReachForIssue(issue),
    buildsWorkflow: await buildsWorkflowOf(issue.id),
    dropUndoable: issue.status === 'dropped' && !('fault' in (await dropUndoStanding(db, issue))),
    contractWait: await contractWaitHoldOf(issue.projectId, issue.id),
    patterns: await issuePatternsOf(issue.projectId, issue.id),
    proposesWorkflows: await proposesWorkflowsOf(issue.id),
    requirement: await requirementOfIssue(issue.id),
    relations: await loadIssueRelations(issue.id, issue.projectId),
    shippedIn: await shippedReleaseOf(issue.projectId, issue.id),
    // the commit its mark names, observed or as the marker stated it (ISS-774)
    markedCommit: (await markedCommitsOf([issue.id])).get(issue.id) ?? null,
    // what the current mark named, as named, who named it, and the repository's reading (ISS-1017)
    markSaid: (await markSaidOf([issue.id])).get(issue.id) ?? null,
    // why the automatic release is not taking it, while it waits unclaimed at the gate (ISS-577)
    releaseHold: (await releaseHoldsOf([issue.id])).get(issue.id) ?? null,
    landedIn: await landedRecordOf(issue.id),
    // ISS-2276 c23: a criterion closed accepted-missed reads so on the issue itself, never as met
    acceptedMissed: [...(await acceptedMissedOf(db, issue.id)).values()],
    carriage: await carriageOfIssue(issue),
    labels: await listIssueLabels(issue.id),
    lessons: await lessonsForCase({
      projectId: issue.projectId,
      key: serialized.displayId,
      text: [issue.title, issue.description, issue.acceptanceCriteria].filter(Boolean).join('\n'),
    }),
    comments: [],
    activity: [],
  };
}

export const issueProjectRoutes = gatedRoutes<{ Variables: AuthVars }>(
  requireAuth(),
  assertEmailVerified(),
);

issueProjectRoutes.get(
  '/:id/user-visible-share',
  zValidator('param', idParamSchema),
  requiresOnParam('project.read', 'id'),
  noQuery,
  async (c) => c.json(await userVisibleShareOf(c.req.valid('param').id)),
);

issueProjectRoutes.get(
  '/:id/lease-seat',
  zValidator('param', idParamSchema),
  requiresOnParam('project.read', 'id'),
  noQuery,
  async (c) => {
    const writer = await callerBoxOf(c.get('userId'), c.get('patDeviceId') ?? null);
    const { box, seats } = await writerSeats(db, writer, currentPatScope()?.run ?? null);
    return c.json({ seat: box ? null : (seats[0] ?? null), box, seats } satisfies LeaseSeat);
  },
);

issueProjectRoutes.post(
  '/:id/issues',
  zValidator('param', idParamSchema),
  // forge_issues create declares the same permission on its projectId (product-door/issues-tool.ts)
  requiresOnParam('project.write', 'id'),
  zValidator('json', issueCreateSchema),
  async (c) => {
    const { id: projectId } = c.req.valid('param');
    const input = c.req.valid('json');
    const userId = c.get('userId');

    if (input.assigneeId) await assertAssigneeIsMember(projectId, input.assigneeId);

    const deviceId = c.get('patDeviceId') ?? null;
    let result: Awaited<ReturnType<typeof createIssue>>;
    try {
      result = await createIssue(
        { ...input, projectId },
        {
          createdById: userId,
          createdByDeviceId: deviceId,
          createdVia: 'web',
          actor: restActor(c),
          scheduleRunId: deviceId
            ? await fireOfCaller({ deviceId, boundProjectId: projectId })
            : null,
        },
      );
    } catch (err) {
      throw toHttpCreateError(err);
    }

    if (result.deduped) return c.json(result, 200);

    const response: Record<string, unknown> = serializeIssue(
      result.issue as IssueRow,
      await activeIssuePrefix(projectId),
      await readLandingShape(projectId),
    );
    response.attachments = result.attachments;
    if (result.attachmentErrors.length > 0) response.attachmentErrors = result.attachmentErrors;
    if (result.relations.length > 0) response.relations = result.relations;
    const warnings = [
      ...result.bodyWarnings,
      ...(result.criteriaWarning ? [result.criteriaWarning] : []),
      ...result.noteWarnings,
    ];
    if (warnings.length > 0) response.warnings = warnings;
    // a birth that asked open names where it stands: opened, or at draft with each gap that held it
    if (result.admission) response.admission = result.admission;
    return c.json(response, 201);
  },
);
issueProjectRoutes.get(
  '/:id/issues',
  zValidator('param', idParamSchema),
  requiresOnParam('project.read', 'id'),
  zValidator('query', issueFiltersSchema, (r) => {
    if (!r.success) {
      refuseLegacyStatusFields(r.data, 'query', ['status', 'statusNot']);
    }
  }),
  async (c) => {
    const { id: projectId } = c.req.valid('param');
    const q = c.req.valid('query');

    const listed = await listIssues(projectId, q, q);
    if (!listed.ok) {
      throw listed.field === 'key'
        ? badRequest(listed.message)
        : badRequest({ [listed.field]: listed.message });
    }
    const rows = await egressForRequest(
      restActor(c).agency,
      projectId,
      'issue',
      listed.rows,
      'the issue list',
    );
    const total = listed.total;

    const listPrefix = await activeIssuePrefix(projectId);
    const serialized = (await withDeliveryHeads(projectId, rows)).map((r) =>
      serializeRestListRow(r, listPrefix),
    );
    if (serialized.length === 0) {
      return c.json(listResponse(c, serialized, total, q));
    }

    const ids = serialized.map((r) => r.id);
    const healthMap = await safeHydratePipelineHealthForIssues(projectId, ids);
    const creatorMap = await hydrateCreatorsForIssues(serialized);
    // a takeable row a dispatch gate holds says which and why, null where none does
    const withheld = await withheldAmong(projectId, serialized);

    if (!q.withAgentSessions) {
      return c.json(
        listResponse(
          c,
          serialized.map((r) => ({
            ...r,
            ...creatorMap.get(r.id),
            pipelineHealth: healthMap.get(r.id) ?? pipelineHealthUnderived(r.status as IssueStatus),
            withheld: withheld.get(r.id) ?? null,
          })),
          total,
          q,
        ),
      );
    }

    const map = await hydrateAgentSessionsForIssues(projectId, ids);
    return c.json(
      listResponse(
        c,
        serialized.map((r) => {
          const bucket = map.get(r.id);
          return {
            ...r,
            ...creatorMap.get(r.id),
            agentSessions: bucket?.agentSessions ?? [],
            agentStatus: bucket?.agentStatus ?? null,
            pipelineHealth: healthMap.get(r.id) ?? pipelineHealthUnderived(r.status as IssueStatus),
            withheld: withheld.get(r.id) ?? null,
          };
        }),
        total,
        q,
      ),
    );
  },
);
