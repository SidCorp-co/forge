import { REASON_PARAGRAPH_MAX } from '@forge/contracts/comments';
import { ReleaseNamingSchema, ReleaseNotesWriteSchema } from '@forge/contracts/release-notes';
import { ReleaseRangeDryRunBodySchema } from '@forge/contracts/release-range-dry-run';
import { RELEASES_SHIPPED_MAX } from '@forge/contracts/releases';
import { Hono } from 'hono';
import { z } from 'zod';
import { loadProjectAccess } from '../lib/authz.js';
import { RefusalError, refused } from '../lib/refusal.js';
import { type AuthVars, assertEmailVerified, requireAuth, restActor } from '../middleware/auth.js';
import { notFound } from '../middleware/route-errors.js';
import { invalid, noQuery, zValidator } from '../middleware/zod-validator.js';
import { requiresByRule, requiresOnParam } from '../permissions/index.js';
import { withdrawApproval } from './approval-withdraw.js';
import {
  approvalRequestSchema,
  decideApproval,
  decideApprovalOfVersion,
  parseDecision,
  requestApproval,
} from './approvals.js';
import { releaseViewerOf, requireReleaseActAs } from './cut-as.js';
import { SETTLES_BY_MASTER_ACT } from './declarations.js';
import { harmBlocks, irreversibleHarmIn } from './irreversible-harm.js';
import { nameReleaseAs } from './naming.js';
import { correctReleaseNote } from './notes-correction.js';
import { findReleaseBatchRun } from './queries.js';
import { rangeDryRun } from './range-dry-run.js';
import { listReleases, listShippedReleases } from './release-list-read.js';
import { readRelease } from './release-read.js';
import { repairRelease } from './release-repair.js';
import {
  decideReleaseStanding,
  releaseStandingBodySchema,
  STANDING_BODY_HINT,
} from './release-standing.js';
import { releaseTagRoutes } from './release-tag-routes.js';
import type { ViewerFacts } from './release-view.js';
import { correctRoster } from './roster-correction.js';
import { judgeRoster } from './roster-judgement.js';
import { siteCorrectionRoutes } from './site-correction-routes.js';

export const releaseVersionRoutes = new Hono<{ Variables: AuthVars }>();
releaseVersionRoutes.route('/', releaseTagRoutes);
releaseVersionRoutes.route('/', siteCorrectionRoutes);
releaseVersionRoutes.use('/:projectId/releases', requireAuth(), assertEmailVerified());
releaseVersionRoutes.use('/:projectId/releases/*', requireAuth(), assertEmailVerified());
releaseVersionRoutes.use(
  '/:projectId/release-batches/:runId/approvals',
  requireAuth(),
  assertEmailVerified(),
);
releaseVersionRoutes.use(
  '/:projectId/release-batches/:runId/approvals/*',
  requireAuth(),
  assertEmailVerified(),
);

releaseVersionRoutes.use(
  '/:projectId/release-batches/range/dry-run',
  requireAuth(),
  assertEmailVerified(),
);

const projectParam = zValidator('param', z.object({ projectId: z.uuid() }));
const versionParam = zValidator(
  'param',
  z.object({ projectId: z.uuid(), version: z.string().min(1).max(40) }),
);
const runParam = zValidator('param', z.object({ projectId: z.uuid(), runId: z.uuid() }));
const approvalParam = zValidator(
  'param',
  z.object({ projectId: z.uuid(), runId: z.uuid(), approvalId: z.uuid() }),
);
const requestBody = zValidator(
  'json',
  approvalRequestSchema,
  invalid(
    'the request is { evidence: { environment, commit, reading }, note? }',
    'RELEASE_APPROVAL_SHAPE',
  ),
);
const decisionBody = zValidator('json', z.unknown());

async function assertRunOfProject(runId: string, projectId: string): Promise<void> {
  const run = await findReleaseBatchRun(runId);
  if (!run || run.projectId !== projectId) throw notFound('release batch not found');
}

function viewerOf(
  c: { get: (k: 'userId' | 'agency') => unknown },
  access: Awaited<ReturnType<typeof loadProjectAccess>>,
  projectId: string,
): Promise<ViewerFacts | null> {
  const userId = c.get('userId');
  const agency = c.get('agency');
  if (typeof userId !== 'string' || (agency !== 'human' && agency !== 'agent'))
    return Promise.resolve(null);
  return releaseViewerOf(access, projectId, userId, agency);
}

releaseVersionRoutes.get(
  '/:projectId/releases',
  projectParam,
  requiresOnParam('project.read', 'projectId'),
  noQuery,
  async (c) => {
    const { projectId } = c.req.valid('param');
    const access = await loadProjectAccess(projectId, c.get('userId'));
    return c.json(await listReleases(projectId, await viewerOf(c, access, projectId), true));
  },
);

// The newest few releases that shipped (ISS-1070): what a page showing the last releases reads, where
// the whole list above is the Releases page's. Registered before `/:version`, which it would match.
releaseVersionRoutes.get(
  '/:projectId/releases/shipped',
  projectParam,
  requiresOnParam('project.read', 'projectId'),
  zValidator(
    'query',
    z.strictObject({ limit: z.coerce.number().int().min(1).max(RELEASES_SHIPPED_MAX) }),
    invalid(
      `the query is ?limit=n, n a whole number from 1 to ${RELEASES_SHIPPED_MAX}: how many of the newest shipped releases to read`,
      'RELEASES_SHIPPED_LIMIT',
    ),
  ),
  async (c) => {
    const { projectId } = c.req.valid('param');
    const { limit } = c.req.valid('query');
    const access = await loadProjectAccess(projectId, c.get('userId'));
    return c.json(
      await listShippedReleases(projectId, await viewerOf(c, access, projectId), limit),
    );
  },
);

releaseVersionRoutes.get(
  '/:projectId/releases/:version',
  versionParam,
  requiresOnParam('project.read', 'projectId'),
  noQuery,
  async (c) => {
    const { projectId, version } = c.req.valid('param');
    const access = await loadProjectAccess(projectId, c.get('userId'));
    return c.json({
      release: await readRelease(projectId, version, await viewerOf(c, access, projectId)),
    });
  },
);

// A release's name and summary (REQ-40 BC-14), written by whoever may cut it: at the cut, or here
// for a release cut without them. Each is held to `ReleaseNamingSchema` and refused by name.
releaseVersionRoutes.put(
  '/:projectId/releases/:version/naming',
  versionParam,
  requiresOnParam('project.admin', 'projectId'),
  zValidator('json', ReleaseNamingSchema),
  async (c) => {
    const { projectId, version } = c.req.valid('param');
    return c.json(await nameReleaseAs(projectId, version, c.req.valid('json'), c.get('userId')));
  },
);

// A release decided by a listed approver, keyed on its version: a cut run's one pending request
// (FB-1537), or the draft of a project that cuts no run (ISS-869), whose decision carries nothing.
releaseVersionRoutes.post(
  '/:projectId/releases/:version/approval',
  versionParam,
  requiresOnParam('releases.approve'),
  decisionBody,
  async (c) => {
    const { projectId, version } = c.req.valid('param');
    const userId = c.get('userId');
    const decision = parseDecision(c.req.valid('json'));
    const decided = await decideApprovalOfVersion({ projectId, version, userId, decision });
    return c.json(decided, 'runId' in decided ? 200 : 201);
  },
);

// A release that ended `failed` though it shipped, settled to what happened by an admin's recorded
// act (ISS-761): who, why and the evidence are kept beside the failure it settles, never over it.
const repairBody = zValidator(
  'json',
  z
    .object({
      outcome: z.literal('shipped'),
      reason: z.string().trim().min(1).max(REASON_PARAGRAPH_MAX),
      evidence: z.string().trim().min(1).max(REASON_PARAGRAPH_MAX),
    })
    .strict(),
  invalid(
    'the repair is { outcome: "shipped", reason, evidence }: why it shipped, and what shows it did',
    'RELEASE_REPAIR_SHAPE',
  ),
);

releaseVersionRoutes.post(
  '/:projectId/releases/:version/repair',
  versionParam,
  SETTLES_BY_MASTER_ACT,
  repairBody,
  async (c) => {
    const { projectId, version } = c.req.valid('param');
    await requireReleaseActAs(
      projectId,
      c.get('userId'),
      restActor(c).agency,
      'repairing a release',
    );
    const { reason, evidence } = c.req.valid('json');
    const done = await repairRelease({
      projectId,
      version,
      userId: c.get('userId'),
      reason,
      evidence,
    });
    return c.json(done, done.repeated ? 200 : 201);
  },
);

releaseVersionRoutes.post(
  '/:projectId/release-batches/:runId/approvals',
  runParam,
  requiresOnParam('project.write', 'projectId'),
  requestBody,
  async (c) => {
    const { projectId, runId } = c.req.valid('param');
    const userId = c.get('userId');
    await assertRunOfProject(runId, projectId);
    return c.json(
      await requestApproval({ projectId, runId, userId, body: c.req.valid('json') }),
      201,
    );
  },
);

releaseVersionRoutes.post(
  '/:projectId/release-batches/:runId/approvals/:approvalId/decision',
  approvalParam,
  // the run's not-found and the decision's shape answer before releases.approve, so no floor
  requiresByRule(
    'release-batch/approvals.ts:decideApproval',
    'releases.approve on the project, once its run is found and the decision is read',
  ),
  decisionBody,
  async (c) => {
    const { projectId, runId, approvalId } = c.req.valid('param');
    const userId = c.get('userId');
    await loadProjectAccess(projectId, userId);
    await assertRunOfProject(runId, projectId);
    const decision = parseDecision(c.req.valid('json'));
    return c.json(await decideApproval({ projectId, runId, approvalId, userId, decision }));
  },
);

// The asker takes back its own pending approval request (ISS-1537): where no approval is required or
// enforced it holds nothing, and it frees the run for a fresh ask. Refused by name for another's request.
releaseVersionRoutes.post(
  '/:projectId/release-batches/:runId/approvals/:approvalId/withdraw',
  approvalParam,
  requiresOnParam('project.write', 'projectId'),
  zValidator(
    'json',
    z
      .strictObject({ reason: z.string().trim().min(1).max(REASON_PARAGRAPH_MAX).optional() })
      .default({}),
  ),
  async (c) => {
    const { projectId, runId, approvalId } = c.req.valid('param');
    await assertRunOfProject(runId, projectId);
    return c.json(
      await withdrawApproval({
        projectId,
        runId,
        approvalId,
        userId: c.get('userId'),
        reason: c.req.valid('json').reason,
      }),
    );
  },
);

// One decision on a release's own standing, by its version (ISS-1770, ISS-1768, ISS-1716, ISS-1703,
// ISS-1318): superseded by a later shipped release, declared live in production, held on its act until
// a date or a condition, or the hold lifted. Whoever may settle a release (the master outside strict).
releaseVersionRoutes.post(
  '/:projectId/releases/:version/standing',
  versionParam,
  SETTLES_BY_MASTER_ACT,
  zValidator(
    'json',
    releaseStandingBodySchema,
    invalid(STANDING_BODY_HINT, 'RELEASE_STANDING_SHAPE'),
  ),
  async (c) => {
    const { projectId, version } = c.req.valid('param');
    await requireReleaseActAs(
      projectId,
      c.get('userId'),
      restActor(c).agency,
      "deciding a release's standing",
    );
    return c.json(
      await decideReleaseStanding({
        projectId,
        version,
        userId: c.get('userId'),
        body: c.req.valid('json'),
      }),
      201,
    );
  },
);

// ISS-1597 — what a release range's migration reading says of a list of changed paths, written
// nowhere: a judge on a served build calls it where `POST release-batches/:runId/range` would record.
releaseVersionRoutes.post(
  '/:projectId/release-batches/range/dry-run',
  projectParam,
  requiresOnParam('project.read', 'projectId'),
  zValidator(
    'json',
    ReleaseRangeDryRunBodySchema,
    invalid(
      'the dry run is { changes: [{ path, change: "added" | "changed" | "removed" }] }: the changed paths of the range to read',
      'RELEASE_RANGE_DRY_RUN_SHAPE',
    ),
  ),
  (c) => c.json(rangeDryRun(c.req.valid('json').changes)),
);

const noteCorrectionSchema = z.strictObject({
  issueId: z.uuid(),
  releaseNotes: ReleaseNotesWriteSchema,
  reason: z.string().trim().min(1).max(REASON_PARAGRAPH_MAX),
});

releaseVersionRoutes.post(
  '/:projectId/releases/:version/note-corrections',
  versionParam,
  requiresOnParam('project.admin', 'projectId'),
  zValidator(
    'json',
    noteCorrectionSchema,
    invalid(
      'the correction is { issueId, releaseNotes: { section, title?, userFacing, technical? }, reason }',
      'RELEASE_NOTE_CORRECTION_SHAPE',
    ),
  ),
  async (c) => {
    const { projectId, version } = c.req.valid('param');
    try {
      const out = await correctReleaseNote({
        projectId,
        version,
        ...c.req.valid('json'),
        userId: c.get('userId'),
        agency: restActor(c).agency,
      });
      return c.json(out, 201);
    } catch (err) {
      if (err instanceof RefusalError)
        return refused(c, err.refusals, 'RELEASE_NOTE_CORRECTION_REFUSED');
      throw err;
    }
  },
);

const rosterJudgementSchema = z.strictObject({
  commit: z.string().min(7).max(64),
  run: z.string().trim().min(1).max(200).optional(),
  verdicts: z
    .array(
      z.strictObject({
        issue: z.string().min(1).max(100),
        criterion: z.number().int().positive(),
        verdict: z.enum(['pass', 'short', 'fail', 'skipped']),
        reason: z.string().min(1).max(REASON_PARAGRAPH_MAX),
      }),
    )
    .max(500),
});

// A release is judged once for its whole roster at the commit it shipped (ISS-1638, REQ-122 BC-11).
releaseVersionRoutes.post(
  '/:projectId/releases/:version/roster-judgement',
  versionParam,
  requiresOnParam('project.write', 'projectId'),
  zValidator(
    'json',
    rosterJudgementSchema,
    invalid(
      'the request is { commit: <the commit the release shipped>, run?: <the judging run, declared over every issue named>, verdicts: [{ issue, criterion, verdict, reason }] }',
      'ROSTER_JUDGEMENT_SHAPE',
    ),
  ),
  async (c) => {
    const { projectId, version } = c.req.valid('param');
    const body = c.req.valid('json');
    try {
      const out = await judgeRoster({
        projectId,
        version,
        commit: body.commit,
        verdicts: body.verdicts,
        run: body.run,
        author: {
          userId: c.get('userId'),
          deviceId: c.get('patDeviceId') ?? null,
          agency: restActor(c).agency,
        },
      });
      return c.json(out, 201);
    } catch (err) {
      if (err instanceof RefusalError) return refused(c, err.refusals, 'ROSTER_JUDGEMENT_REFUSED');
      throw err;
    }
  },
);

const harmCheckSchema = z.strictObject({
  files: z
    .array(z.strictObject({ path: z.string().min(1).max(500), content: z.string().max(400_000) }))
    .min(1)
    .max(200),
});

// Before a ship, only irreversible harm is read (ISS-1638, REQ-122 BC-14): a tool the release run calls
// with the change it ships. It writes nothing and holds nothing: the run decides.
releaseVersionRoutes.post(
  '/:projectId/releases/harm-check',
  projectParam,
  requiresOnParam('project.write', 'projectId'),
  zValidator(
    'json',
    harmCheckSchema,
    invalid(
      'the request is { files: [{ path, content }] }: the change the release ships',
      'HARM_CHECK_SHAPE',
    ),
  ),
  (c) => {
    const harms = irreversibleHarmIn(c.req.valid('json').files);
    return c.json({
      harms,
      blocks: harms.some(harmBlocks),
      dryRunRequired: harms.some((h) => h.kind === 'destructive-data'),
    });
  },
);

// The issues a shipped release's head already holds but its roster omitted, recorded as shipped in
// it with who and why (ISS-1671, ISS-1594): each is settled as a shipped-in record would, and one the
// record refuses is named in `refused`.
const rosterCorrectionBody = zValidator(
  'json',
  z
    .object({
      issueIds: z.array(z.uuid()).min(1).max(200),
      reason: z.string().trim().min(1).max(REASON_PARAGRAPH_MAX),
      evidence: z.string().trim().min(10).max(REASON_PARAGRAPH_MAX),
      from: z.string().trim().min(1).max(40).optional(),
    })
    .strict(),
  invalid(
    'the correction is { issueIds, reason, evidence, from? }: the issues the release omitted (1 to 200), why its roster was incomplete, and the git command and answer showing its head holds them; `from` names the release that lists them now and did not carry them, so each moves onto this one',
    'RELEASE_ROSTER_CORRECTION_SHAPE',
  ),
);

releaseVersionRoutes.post(
  '/:projectId/releases/:version/roster-corrections',
  versionParam,
  SETTLES_BY_MASTER_ACT,
  rosterCorrectionBody,
  async (c) => {
    const { projectId, version } = c.req.valid('param');
    await requireReleaseActAs(
      projectId,
      c.get('userId'),
      restActor(c).agency,
      "correcting a release's roster",
    );
    return c.json(
      await correctRoster({ projectId, version, userId: c.get('userId'), ...c.req.valid('json') }),
      201,
    );
  },
);
