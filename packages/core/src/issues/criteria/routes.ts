/**
 * ISS-55 — an issue's criteria and the verdicts on them, over REST. Transport only: the rules are
 * `store.ts` and `verdict-input.ts`, which every door calls.
 *
 *   GET  /api/issues/:id/criteria   live criteria in order, each with its latest verdict and its `weighing`
 *                                   (`criteria-weighing.ts`), and the retired ones with all their verdicts
 *   PUT  /api/issues/:id/criteria   the plan step's write: replace the criteria (renders the text; `dryRun: true` runs every check, keeps nothing),
 *                                   answering `verdicts`: which recorded verdicts it kept and voided;
 *                                   past the lock, the holder's one add to an issue with none (ISS-1080)
 *   GET  /api/issues/:id/criteria/:ref   one live criterion (`ref` its number or id) with its wording history
 *   PATCH /api/issues/:id/criteria/:ref  correct its wording: keeps its id and every verdict on it,
 *                                   recording the old and new text on its history
 *   POST /api/issues/:id/criteria/:ref/supersede   retire a landed criterion as superseded by a later
 *                                   landed issue's criterion, with why (REQ-48 BC-18, ISS-1240)
 *   POST /api/issues/:id/criteria/traces   tie it to business criteria of its requirement: `ties` traces existing lines
 *                                   keeping their verdicts, `codes` adds a line per code (refreshes one on an earlier wording;
 *                                   on a landed issue a new one only with `deliveredIn`, ISS-2355);
 *                                   the agents' act, refused from the web on a person's session (REQ-68 BC-6)
 *   POST /api/issues/:id/criteria/:ref/retract   take back a trace added in error while it is unjudged, with why (ISS-2355)
 *   POST /api/issues/:id/verdicts   one verdict on one criterion, with the probe it keeps, answering
 *                                   `notCounted` by name where it will never count (ISS-475)
 *   GET  /api/issues/:id/judged-build   the build a verdict on it defaults to (REQ-6 BC-2, BC-4)
 */

import { PROBE_SHAPE } from '@forge/contracts/criterion-probes';
import { Hono, type MiddlewareHandler } from 'hono';
import { egressForRequest } from '../../lib/data-egress.js';
import { refused } from '../../lib/refusal.js';
import {
  type AuthVars,
  assertEmailVerified,
  requireAuth,
  restActor,
} from '../../middleware/auth.js';
import { idParamSchema, notFound } from '../../middleware/route-errors.js';
import { nestedFieldShape, zValidator } from '../../middleware/zod-validator.js';
import { requiresOnResolved } from '../../permissions/index.js';
import { callerBoxOf } from '../caller-box.js';
import { unresolvedEvidenceOf } from '../criteria-verdicts.js';
import { heldIssue, ISSUE_PROJECT, projectScopeQuery } from '../issue-route-ref.js';
import { judgedBuildOf } from '../ports.js';
import { findIssueById } from '../read-service.js';
import { issueUserVisibleRoutes } from '../user-visible-routes.js';
import {
  criteriaPutSchema,
  criteriaTracePostSchema,
  criterionParamSchema,
  criterionPatchSchema,
  criterionRetractSchema,
  criterionSupersedeSchema,
  verdictPostSchema,
} from './input-schemas.js';
import {
  addVerdict,
  correctCriterion,
  readCriteriaWithDrafts as readCriteria,
  readCriteriaAndRetired,
  readCriterion,
  replaceCriteria,
  replaceCriteriaDryRun,
  retractTrace,
  supersedeCriterion,
  traceCriteria,
} from './service.js';

export const issueCriteriaRoutes = new Hono<{ Variables: AuthVars }>();

// beside the criteria, the issue's other lead-owned mark (REQ-137 BC-1); its own gate, its own file
issueCriteriaRoutes.route('/', issueUserVisibleRoutes);

issueCriteriaRoutes.use('/:id/criteria', requireAuth(), assertEmailVerified());
// `/:id/criteria/:ref` also gates `/:id/criteria/traces`
issueCriteriaRoutes.use('/:id/criteria/:ref', requireAuth(), assertEmailVerified());
issueCriteriaRoutes.use('/:id/criteria/:ref/supersede', requireAuth(), assertEmailVerified());
issueCriteriaRoutes.use('/:id/criteria/:ref/retract', requireAuth(), assertEmailVerified());
issueCriteriaRoutes.use('/:id/verdicts', requireAuth(), assertEmailVerified());
issueCriteriaRoutes.use('/:id/judged-build', requireAuth(), assertEmailVerified());

/** An issue's criteria, live and retired, as this caller may read them: every answer passes the same egress. */
async function criteriaShown(
  agency: Parameters<typeof egressForRequest>[0],
  issue: Parameters<typeof readCriteria>[0] & { projectId: string; id: string },
) {
  return egressForRequest(
    agency,
    issue.projectId,
    'issue.criteria',
    await readCriteriaAndRetired(issue),
    `the criteria of ${issue.id}`,
  );
}

issueCriteriaRoutes.get(
  '/:id/criteria',
  zValidator('param', idParamSchema),
  requiresOnResolved('project.read', ISSUE_PROJECT),
  projectScopeQuery,
  async (c) => {
    const { id } = c.req.valid('param');
    const issue = await heldIssue(id, c.get('userId'), 'project.read');
    return c.json(await criteriaShown(c.get('agency'), issue));
  },
);

issueCriteriaRoutes.put(
  '/:id/criteria',
  zValidator('param', idParamSchema),
  requiresOnResolved('project.write', ISSUE_PROJECT),
  zValidator('json', criteriaPutSchema),
  async (c) => {
    const { id } = c.req.valid('param');
    const { criteria, dryRun } = c.req.valid('json');
    const issue = await heldIssue(id, c.get('userId'), 'project.write');
    const actor = restActor(c);
    const writer = {
      actor: { type: 'user' as const, id: actor.id, agency: actor.agency },
      box: await callerBoxOf(actor.id, c.get('patDeviceId') ?? null),
    };
    if (dryRun) {
      const would = await replaceCriteriaDryRun(id, criteria, writer);
      if (!would) throw notFound('issue not found');
      return c.json({ dryRun: true as const, written: false as const, verdicts: would });
    }
    const verdicts = await replaceCriteria(id, criteria, writer);
    if (!verdicts) throw notFound('issue not found');
    return c.json({ ...(await criteriaShown(c.get('agency'), issue)), verdicts });
  },
);

issueCriteriaRoutes.get(
  '/:id/criteria/:ref',
  zValidator('param', criterionParamSchema),
  requiresOnResolved('project.read', ISSUE_PROJECT),
  projectScopeQuery,
  async (c) => {
    const { id, ref } = c.req.valid('param');
    const issue = await heldIssue(id, c.get('userId'), 'project.read');
    return c.json(
      await egressForRequest(
        c.get('agency'),
        issue.projectId,
        'issue.criteria',
        await readCriterion(issue, ref),
        `a criterion of ${issue.id}`,
      ),
    );
  },
);

issueCriteriaRoutes.patch(
  '/:id/criteria/:ref',
  zValidator('param', criterionParamSchema),
  requiresOnResolved('project.write', ISSUE_PROJECT),
  zValidator('json', criterionPatchSchema),
  async (c) => {
    const { id, ref } = c.req.valid('param');
    const { statement, reason } = c.req.valid('json');
    const issue = await heldIssue(id, c.get('userId'), 'project.write');
    const done = await correctCriterion({
      issueId: issue.id,
      ref,
      statement,
      reason,
      actor: { type: 'user', id: c.get('userId'), agency: restActor(c).agency },
    });
    if (!done) throw notFound('issue not found');
    return c.json({
      ...done,
      // the id is kept, so every verdict recorded on the criterion stands on the corrected wording
      verdicts: { kept: done.keptVerdicts, voided: [] },
    });
  },
);

issueCriteriaRoutes.post(
  '/:id/criteria/:ref/supersede',
  zValidator('param', criterionParamSchema),
  requiresOnResolved('project.write', ISSUE_PROJECT),
  zValidator('json', criterionSupersedeSchema),
  async (c) => {
    const { id, ref } = c.req.valid('param');
    const { by, criterion, reason } = c.req.valid('json');
    const issue = await heldIssue(id, c.get('userId'), 'project.write');
    const done = await supersedeCriterion({
      issueId: issue.id,
      ref,
      by,
      criterion,
      reason,
      actor: { type: 'user', id: c.get('userId'), agency: restActor(c).agency },
    });
    if (!done) throw notFound('issue not found');
    return c.json({ superseded: done, ...(await criteriaShown(c.get('agency'), issue)) }, 201);
  },
);

/**
 * Tying an issue to its requirement's criteria is the agents' act, never a product page's (REQ-68
 * BC-6): the master and its runs tie through this door on their tokens; a person at the web, on its
 * session cookie, is refused by name and nothing is written (judge run d47d6de0 at dev.489 read a
 * "Tie to REQ-66 criteria" dialog on ISS-639).
 */
const agentsTie: MiddlewareHandler<{ Variables: AuthVars }> = async (c, next) => {
  if (!c.get('sessionCookie')) return next();
  return refused(
    c,
    [
      {
        code: 'CRITERIA_TRACE_ACT_FORBIDDEN',
        path: '',
        detail:
          "a person ties no issue to its requirement's criteria: the project's agents keep an issue's criteria, and a stuck one reaches you as a decision on the requirement",
      },
    ],
    'CRITERIA_TRACE_ACT_FORBIDDEN',
  );
};

issueCriteriaRoutes.post(
  '/:id/criteria/traces',
  zValidator('param', idParamSchema),
  requiresOnResolved('project.write', ISSUE_PROJECT),
  agentsTie,
  zValidator('json', criteriaTracePostSchema),
  async (c) => {
    const { id } = c.req.valid('param');
    const { ties = [], codes = [], deliveredIn = null } = c.req.valid('json');
    const issue = await heldIssue(id, c.get('userId'), 'project.write');
    await traceCriteria(
      issue.id,
      { ties, codes, deliveredIn },
      { type: 'user', id: c.get('userId'), agency: restActor(c).agency },
    );
    return c.json(await criteriaShown(c.get('agency'), issue), 201);
  },
);

issueCriteriaRoutes.post(
  '/:id/criteria/:ref/retract',
  zValidator('param', criterionParamSchema),
  requiresOnResolved('project.write', ISSUE_PROJECT),
  agentsTie,
  zValidator('json', criterionRetractSchema),
  async (c) => {
    const { id, ref } = c.req.valid('param');
    const { reason } = c.req.valid('json');
    const issue = await heldIssue(id, c.get('userId'), 'project.write');
    const done = await retractTrace({
      issueId: issue.id,
      ref,
      reason,
      actor: { type: 'user', id: c.get('userId'), agency: restActor(c).agency },
    });
    if (!done) throw notFound('issue not found');
    return c.json({ retracted: done, ...(await criteriaShown(c.get('agency'), issue)) }, 201);
  },
);

issueCriteriaRoutes.post(
  '/:id/verdicts',
  zValidator('param', idParamSchema),
  requiresOnResolved('project.write', ISSUE_PROJECT),
  zValidator(
    'json',
    verdictPostSchema,
    nestedFieldShape('probe', 'VERDICT_PROBE_SHAPE', PROBE_SHAPE),
  ),
  async (c) => {
    const { id } = c.req.valid('param');
    const body = c.req.valid('json');
    const issue = await heldIssue(id, c.get('userId'), 'project.write');
    const written = await addVerdict({
      issue,
      draft: {
        criterion: body.criterion,
        verdict: body.verdict,
        reason: body.reason ?? null,
        identity: body.identity ?? null,
        evidence: body.evidence ?? [],
        covers: body.covers,
        judge: body.judge,
        probe: body.probe,
        withoutClip: body.withoutClip ?? null,
        acceptedOn: body.acceptedOn ?? null,
        releaseVisual: body.releaseVisual ?? null,
        integrationProof: body.integrationProof ?? null,
      },
      author: {
        userId: c.get('userId'),
        deviceId: c.get('patDeviceId') ?? null,
        agency: restActor(c).agency,
      },
      run: body.run,
    });
    const criterion = (await readCriteria(issue)).find((row) => row.n === written.criterion);
    return c.json(
      {
        verdictId: written.id,
        // this run's latest verdict on the criterion, sent again word for word: nothing was written
        duplicate: written.duplicate,
        criterion,
        notCounted: written.notCounted,
        // what this verdict cites that the weighing will not count (kept, never refused); else null
        unresolved: await unresolvedEvidenceOf(issue.id, body.evidence ?? []),
        countedUnderCutover: written.countedUnderCutover,
      },
      written.duplicate ? 200 : 201,
    );
  },
);

issueCriteriaRoutes.get(
  '/:id/judged-build',
  zValidator('param', idParamSchema),
  requiresOnResolved('project.read', ISSUE_PROJECT),
  projectScopeQuery,
  async (c) => {
    const { id } = c.req.valid('param');
    await heldIssue(id, c.get('userId'), 'project.read');
    const issue = await findIssueById(id);
    if (!issue) throw notFound('issue not found');
    return c.json(
      await judgedBuildOf({
        id: issue.id,
        projectId: issue.projectId,
        mergedAt: issue.mergedAt,
        mergedCommitSha: issue.mergedCommitSha,
        mergedPaths: issue.mergedPaths,
      }),
    );
  },
);
