/**
 * The merge claim, as its own route module.
 *
 * `merged_at` is not a field like the others: `jobs/queued-gates.ts` reads it
 * to release every `blocks` dependent, so writing it says work shipped. These
 * two routes are the one door that says it.
 *
 * ISS-959 — the mark also records the commit it was made at, so the claim is
 * checkable rather than a judgement call read out of the note's prose.
 *
 * ISS-1017 — whether work is done is the agent's call: the mark refuses no evidence it lacks, and
 * records what it names, as named, with who named it (`mark-said.ts`).
 *
 * ISS-1073 added the OTHER door, which merges through the source host and so is
 * the integration door's (`integration-door/issue-merge-routes.ts`); the two read
 * as a pair on purpose: `POST /:id/merge` is a claim that work shipped, and
 * `POST /:id/merge-pull-request` is the operation that ships it. The first takes
 * somebody's word and stamps a timestamp; the second merges as the App and the
 * same operation writes the timestamp AND the commit, so a reader comparing them
 * can see which kind of record they are asking for. The floor differs for the
 * same reason: a claim needs `member`, and a write to the repository needs
 * `member` for both.
 */

import { REASON_PARAGRAPH_MAX } from '@forge/contracts/comments';
import { LANDED_CONTRACT } from '@forge/contracts/ecosystem';
import { RECORD_REVIEW_SHAPE, recordReviewRequestSchema } from '@forge/contracts/issue-review';
import {
  changedPathsSchema,
  landingArtifactsSchema,
  liveReadingSchema,
} from '@forge/contracts/landing-artifacts';
import { MERGE_CHECK_SHAPE, mergeCheckReportSchema } from '@forge/contracts/merge-check';
import { type Context, Hono } from 'hono';
import { z } from 'zod';
import { logger } from '../lib/logger.js';
import { type AuthVars, assertEmailVerified, requireAuth, restActor } from '../middleware/auth.js';
import { idParamSchema } from '../middleware/route-errors.js';
import { strictBody, zValidator } from '../middleware/zod-validator.js';
import { requiresOnResolved } from '../permissions/index.js';
import {
  GATE_LOG_SHAPE,
  gateLogBodySchema,
  type LandingEvidence,
  landingWarningOf,
  recordGateLog,
} from './gate-log.js';
import { heldIssue, ISSUE_PROJECT, projectScopeQuery } from './issue-route-ref.js';
import { landingOfMark, refuseLandingOnUnmark, refuseReasonOnMark } from './landed-at.js';
import { mergedLandingSchema } from './landing-evidence.js';
import { markClaimsOf, namedCriteriaOf, refuseCriteriaOnUnmark } from './mark-criteria.js';
import { recordMergeCheck } from './merge-check.js';
import { warningsOf } from './merge-check-rules.js';
import { correctClosedMerge } from './merge-correction.js';
import { applyMergeMarker, mergedCommitShaSchema } from './merge-marker.js';
import { landingMapOf } from './module-map-port.js';
import { settleReleaseOnMark } from './owed-merges.js';
import { issueReviewOf, recordReview } from './review.js';

export const issueMergeRoutes = new Hono<{ Variables: AuthVars }>();

issueMergeRoutes.use('*', requireAuth(), assertEmailVerified());

const mergeMarkerBodySchema = z
  .object({
    target: z.string().trim().min(1).max(200).optional(),
    note: z.string().trim().min(1).max(REASON_PARAGRAPH_MAX).optional(),
    reason: z.string().max(REASON_PARAGRAPH_MAX).optional(),
    commit: mergedCommitShaSchema.optional(),
    landing: mergedLandingSchema.optional(),
    artifacts: landingArtifactsSchema.optional(),
    changedPaths: changedPathsSchema.optional(),
    liveReading: liveReadingSchema.optional(),
    /** When the commit landed, as the marker says (ISS-1226); absent, the mark's own time. */
    landedAt: z.iso.datetime().optional(),
    /** The older spelling of `landedAt`, which the plugin's `mark_merged` sends. */
    mergedAt: z.iso.datetime().optional(),
    contracts: z
      .array(
        z.string().regex(LANDED_CONTRACT, 'a contract version is <project>/<contract>@<version>'),
      )
      .max(20)
      .optional(),
    adoptions: z
      .array(
        z.string().regex(LANDED_CONTRACT, 'an adopted version is <project>/<contract>@<version>'),
      )
      .min(1, 'adoptions names at least one <project>/<contract>@<version> the issue adopted')
      .max(20)
      .optional(),
    criteria: z.array(z.number().int().positive()).min(1).max(500).optional(),
  })
  .strict();

async function runMergeMarker(
  c: Context<{ Variables: AuthVars }>,
  op: 'mark' | 'unmark',
): Promise<Response> {
  const { id: issueId } = c.req.valid('param' as never) as { id: string };
  const body = c.req.valid('json' as never) as z.infer<typeof mergeMarkerBodySchema>;
  const userId = c.get('userId');

  const scope = await heldIssue(issueId, userId, 'project.write');
  const issue = { id: scope.id, projectId: scope.projectId, mergedAt: scope.mergedAt };

  // refused before anything is written: a landing not yet come, or one an unmark would drop
  if (op === 'unmark') {
    refuseLandingOnUnmark(body);
    refuseCriteriaOnUnmark(body);
  } else refuseReasonOnMark(body.reason);
  const landedAt = op === 'mark' ? landingOfMark(body) : null;
  const actor = restActor(c);
  const criteria = op === 'mark' ? await namedCriteriaOf(issueId, body.criteria) : [];
  const { action, mark, markDetail, artifacts, said, by, commitReading, landingEvidence } =
    await applyMergeMarker({
      issue,
      op,
      ...(body.target ? { target: body.target } : {}),
      ...(body.note ? { note: body.note } : {}),
      ...(body.reason !== undefined ? { reason: body.reason } : {}),
      ...(body.commit ? { commit: body.commit } : {}),
      ...(body.landing ? { landing: body.landing } : {}),
      ...(body.artifacts ? { artifacts: body.artifacts } : {}),
      ...(body.changedPaths ? { changedPaths: body.changedPaths } : {}),
      ...(body.liveReading ? { liveReading: body.liveReading } : {}),
      ...(landedAt ? { mergedAt: landedAt } : {}),
      ...(body.contracts ? { contracts: body.contracts } : {}),
      ...(body.adoptions ? { adoptions: body.adoptions } : {}),
      ...(op === 'mark' ? { criteria } : {}),
      actor: {
        agency: actor.agency,
        commentAuthorId: userId,
        hookActor: { type: actor.type, id: actor.id, agency: actor.agency },
        box: c.get('patDeviceId') ?? c.get('deviceId') ?? null,
      },
    });
  // ISS-774: the agent's mark is one of the two writes that may close a change-request release whose
  // last request merged on the host, Forge's own merge route being the other; the host's report is not
  if (op === 'mark') {
    await settleReleaseOnMark(issueId, { type: actor.type, id: actor.id, agency: actor.agency });
  }
  // ISS-1126 — `mark` and `detail` say which kind of record this call left. Without them a
  // caller reads `action: 'merged'` and has no way to learn that what it wrote is a claim
  // Forge did not observe; the sentence has been composed for the audit trail since ISS-959
  // and never reached the one party that could act on it.
  // ISS-1017 — what the call named, as named, who named it, and what the repository said of a commit
  // it named: the mark takes the agent's word, so the answer shows the word it took.
  // ISS-1256 r5: a landing is where work finishes, so the mark shows what the issue's module holds
  // and the call that records a term or rule there; a day of landings wrote none while the step sat
  // only in cards nobody opened at this moment. A read: it writes, infers and refuses nothing.
  return c.json({
    id: issueId,
    action,
    mark,
    detail: markDetail,
    artifacts,
    ...(op === 'mark'
      ? {
          said,
          by,
          commitReading,
          claims: await markClaimsOf(issueId, criteria),
          landingEvidence,
          warnings: await landingWarningsOf(scope.projectId, landingEvidence),
          moduleMap: await moduleMapOfMark(scope.projectId, issueId),
        }
      : {}),
  });
}

async function landingWarningsOf(
  projectId: string,
  evidence: LandingEvidence | null,
): Promise<string[]> {
  const warning = evidence ? await landingWarningOf(projectId, evidence) : null;
  return warning ? [warning] : [];
}

/**
 * The mark's module map, read after the mark is written: a failed read never turns a written mark into
 * an error the caller would retry, so it answers null and is logged by name.
 */
async function moduleMapOfMark(projectId: string, issueId: string) {
  try {
    return await landingMapOf(projectId, issueId);
  } catch (err) {
    logger.warn({ err, projectId, issueId }, 'merge mark: the module map read failed');
    return null;
  }
}

const mergeMarkerValidators = [
  zValidator('param', idParamSchema),
  requiresOnResolved('project.write', ISSUE_PROJECT),
  zValidator('json', mergeMarkerBodySchema),
] as const;

issueMergeRoutes.post('/:id/merge', ...mergeMarkerValidators, (c) => runMergeMarker(c, 'mark'));
issueMergeRoutes.delete('/:id/merge', ...mergeMarkerValidators, (c) => runMergeMarker(c, 'unmark'));

// ISS-1027: a closed issue's misread landing, replaced in place under the permission the mark takes;
// the status never moves and the correction is written on the issue's history (`merge-correction.ts`)
const mergeCorrectionBodySchema = z
  .object({
    commit: z.string().optional(),
    /** A non-code landing in place of `commit` (ISS-2276 c9): a server order, a CMS entry, a named artifact. */
    landing: mergedLandingSchema.optional(),
    artifacts: landingArtifactsSchema.optional(),
    reason: z.string().max(REASON_PARAGRAPH_MAX).optional(),
    misread: z.string().trim().max(REASON_PARAGRAPH_MAX).optional(),
    /** When the commit named landed (ISS-1226), held to the mark's refusals; `mergedAt` is its older spelling. */
    landedAt: z.iso.datetime().optional(),
    mergedAt: z.iso.datetime().optional(),
  })
  .strict();

issueMergeRoutes.post(
  '/:id/merge/correction',
  zValidator('param', idParamSchema),
  requiresOnResolved('project.write', ISSUE_PROJECT),
  zValidator('json', mergeCorrectionBodySchema),
  async (c) => {
    const { id } = c.req.valid('param');
    const body = c.req.valid('json');
    const scope = await heldIssue(id, c.get('userId'), 'project.write');
    // refused before anything is written, as the mark's landing is (`landed-at.ts`)
    const landedAt = landingOfMark(body);
    const actor = restActor(c);
    return c.json(
      await correctClosedMerge({
        issueId: scope.id,
        input: {
          commit: body.commit,
          landing: body.landing,
          artifacts: body.artifacts,
          reason: body.reason,
          misread: body.misread,
          mergedAt: landedAt ?? undefined,
        },
        actor: { type: actor.type, id: actor.id, agency: actor.agency },
      }),
    );
  },
);

// The merge check's record (Issue to release r20 `rule-merge`, ISS-472): the report a project's check
// wrote, refused by the name of what failed or recorded on the issue for the mark to ask for.
issueMergeRoutes.post(
  '/:id/merge-check',
  zValidator('param', idParamSchema),
  requiresOnResolved('project.write', ISSUE_PROJECT),
  strictBody(mergeCheckReportSchema, MERGE_CHECK_SHAPE),
  async (c) => {
    const { id } = c.req.valid('param');
    const report = c.req.valid('json');
    const scope = await heldIssue(id, c.get('userId'), 'project.write');
    const actor = restActor(c);
    const record = await recordMergeCheck({
      issue: { id: scope.id, projectId: scope.projectId },
      report,
      actor: { type: actor.type, id: actor.id, agency: actor.agency },
      box: c.get('patDeviceId') ?? c.get('deviceId') ?? null,
    });
    return c.json(
      { id: scope.id, allowed: true, head: report.head, record, warnings: warningsOf(report) },
      201,
    );
  },
);

// The landing gate's log (REQ-137 BC-5, ISS-1993): kept with the commit it ran at and the exit code
// its last line names, which the merge mark then asks for (`gate-log.ts:landingEvidenceRefusal`).
issueMergeRoutes.post(
  '/:id/gate-log',
  zValidator('param', idParamSchema),
  requiresOnResolved('project.write', ISSUE_PROJECT),
  strictBody(gateLogBodySchema, GATE_LOG_SHAPE),
  async (c) => {
    const { id } = c.req.valid('param');
    const scope = await heldIssue(id, c.get('userId'), 'project.write');
    const actor = restActor(c);
    const recorded = await recordGateLog({
      issue: { id: scope.id, projectId: scope.projectId },
      body: c.req.valid('json'),
      box: c.get('patDeviceId') ?? c.get('deviceId') ?? null,
      actor: { id: actor.id, agency: actor.agency },
    });
    return c.json({ id: scope.id, gateLog: recorded }, 201);
  },
);

// The review (Issue to release r20 `rule-merge`, REQ-36 BC-8, ISS-473): what a review of the issue
// owes and those recorded, and the record of one, refused by name or kept for the mark to ask for.
issueMergeRoutes.get(
  '/:id/review',
  zValidator('param', idParamSchema),
  requiresOnResolved('project.read', ISSUE_PROJECT),
  projectScopeQuery,
  async (c) => {
    const { id } = c.req.valid('param');
    const scope = await heldIssue(id, c.get('userId'), 'project.read');
    return c.json(await issueReviewOf({ id: scope.id, projectId: scope.projectId }));
  },
);

issueMergeRoutes.post(
  '/:id/review',
  zValidator('param', idParamSchema),
  requiresOnResolved('project.write', ISSUE_PROJECT),
  strictBody(recordReviewRequestSchema, RECORD_REVIEW_SHAPE),
  async (c) => {
    const { id } = c.req.valid('param');
    const scope = await heldIssue(id, c.get('userId'), 'project.write');
    const actor = restActor(c);
    const { review } = await recordReview({
      issue: { id: scope.id, projectId: scope.projectId, status: scope.status },
      body: c.req.valid('json'),
      actor: { type: actor.type, id: actor.id, agency: actor.agency },
      author: { userId: actor.id, agency: actor.agency },
      box: c.get('patDeviceId') ?? c.get('deviceId') ?? null,
    });
    return c.json({ id: scope.id, review }, 201);
  },
);
