import { REASON_LINE_MAX } from '@forge/contracts/comments';
import { gateSays } from '@forge/contracts/gate-profiles';
import {
  type ReleaseApprovalView,
  type ReleaseCarriedCriterion,
  type ReleaseDraftApprovalView,
  releaseThroughChangeRequests,
} from '@forge/contracts/releases';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../db/client.js';
import { uuidArray } from '../db/raw-sql.js';
import { rowsPerId } from '../db/read-memo.js';
import { pipelineRuns } from '../db/schema.js';
import { type ReleaseApprovalRow, releaseApprovals } from '../db/schema-release-ledger.js';
import { peopleOf } from '../lib/people.js';
import { agrees } from '../lib/plural.js';
import { RefusalError } from '../lib/refusal.js';
import { notFound } from '../middleware/route-errors.js';
import { emitEvent } from '../outbox/index.js';
import {
  approvalRequired,
  bindingOf,
  environmentsOf,
  gateOf,
  readReleasePath,
} from '../project-config/index.js';
import { type Carry, parseCarry } from './approval-carry.js';
import { approvalChecklistRefusals } from './approval-checklist.js';
import {
  decideDraftApprovalBy,
  deciderColumns,
  deciderRefusal,
  draftNotApprovableWhy,
  type ReleaseDecider,
} from './draft-approval.js';
import { runCutAs } from './naming.js';
import { refuseRelease } from './refuse.js';
import { recordUnapproved } from './unapproved.js';

// The issues kernel still reads the approval fact here; it is project-config's (`release-path.ts`).
export { approvalRequired };

const SHA = /^[0-9a-f]{40}$/;
const ENV_NAME = /^[a-z][a-z0-9-]{0,62}$/;

export const approvalRequestSchema = z.strictObject({
  evidence: z.strictObject({
    /** The environment the reading was taken on; absent on a release that merges change requests. */
    environment: z.string().regex(ENV_NAME).optional(),
    commit: z.string().regex(SHA),
    reading: z.string().trim().min(1).max(500),
  }),
  note: z.string().trim().min(1).max(REASON_LINE_MAX).optional(),
});
type ApprovalRequest = z.infer<typeof approvalRequestSchema>;

const DECISIONS = ['approve', 'return'] as const;

export type Decision =
  | { decision: 'approve'; reason?: string; carry?: Carry }
  | { decision: 'return'; reason: string };

// each wrong decision body is refused by what is wrong with it: an unknown verb and a return with no reason are different mistakes, and a schema's "Invalid input" names neither
export function parseDecision(raw: unknown): Decision {
  const body = (
    typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? raw : null
  ) as Record<string, unknown> | null;
  if (!body) {
    throw refuseRelease(
      'RELEASE_DECISION_UNKNOWN',
      'the body is { decision, reason?, carry? }',
      '',
    );
  }
  const extra = Object.keys(body).filter(
    (k) => k !== 'decision' && k !== 'reason' && k !== 'carry',
  );
  if (extra.length > 0) {
    throw refuseRelease(
      'RELEASE_APPROVAL_SHAPE',
      `unknown ${agrees(extra.length, 'key', 'keys')} ${extra.join(', ')}; a decision is { decision: "approve", reason, carry? } or { decision: "return", reason }`,
    );
  }
  if (body.decision !== 'approve' && body.decision !== 'return') {
    throw refuseRelease(
      'RELEASE_DECISION_UNKNOWN',
      `decision ${JSON.stringify(body.decision)} is not one of ${DECISIONS.join(' | ')}`,
    );
  }
  if (body.decision === 'approve') {
    // the reason is the release approval checklist's own question, which the decision judges
    // (`approval-checklist.ts`); a reason that is not text is the body's shape, refused here
    if (body.reason !== undefined && typeof body.reason !== 'string') {
      throw refuseRelease('RELEASE_APPROVAL_SHAPE', "an approval's reason is text", '/reason');
    }
    return {
      decision: 'approve',
      ...(body.reason === undefined ? {} : { reason: body.reason }),
      ...(body.carry === undefined ? {} : { carry: parseCarry(body.carry) }),
    };
  }
  if (body.carry !== undefined) {
    throw refuseRelease(
      'RELEASE_APPROVAL_SHAPE',
      'a return carries nothing: only an approval carries unproven criteria past the release approval checklist',
      '/carry',
    );
  }
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  if (reason.length < 1 || reason.length > 1000) {
    throw refuseRelease(
      'RELEASE_RETURN_WITHOUT_REASON',
      'a return says why, in 1 to 1000 characters: the master reads it before it asks again',
    );
  }
  return { decision: 'return', reason };
}

export interface ApprovalView extends ReleaseApprovalView {
  runId: string;
}

export async function approvalViews(rows: readonly ReleaseApprovalRow[]): Promise<ApprovalView[]> {
  const people = await peopleOf(rows.flatMap((r) => [r.requestedByUser, r.decidedByUser]));
  const who = (id: string) => ({
    id,
    name: people.get(id)?.name ?? 'Unknown',
    kind: people.get(id)?.kind ?? 'human',
  });
  // a decider declared by chat identity reads by the name the room showed (REQ-90 BC-15)
  const decider = (r: ReleaseApprovalRow) =>
    r.decidedByChatAccount
      ? {
          id: r.decidedByChatAccount,
          name: r.decidedByChatName ?? 'Unknown',
          kind: 'human' as const,
        }
      : r.decidedByUser
        ? who(r.decidedByUser)
        : null;
  return rows.map((r) => ({
    id: r.id,
    runId: r.runId,
    requestedBy: who(r.requestedByUser),
    requestedAt: r.requestedAt.toISOString(),
    evidence: {
      environment: r.evidenceEnvironment,
      commit: r.evidenceCommit,
      reading: r.evidenceReading,
    },
    note: r.note,
    decision: r.decision ?? null,
    decidedBy: decider(r),
    decidedAt: r.decidedAt ? r.decidedAt.toISOString() : null,
    reason: r.reason,
    carried: r.carried,
  }));
}

export async function approvalsOfRuns(runIds: readonly string[]): Promise<ReleaseApprovalRow[]> {
  // a run's approvals are its own: every project's asks are one read (ISS-1070 r6), in one order
  const rows = await rowsPerId(
    'releaseApprovals',
    runIds,
    (some) =>
      db
        .select()
        .from(releaseApprovals)
        .where(sql`${releaseApprovals.runId} = ANY(${uuidArray(some)})`)
        .orderBy(desc(releaseApprovals.requestedAt), desc(releaseApprovals.id)),
    (r) => r.runId,
  );
  return rows.sort(
    (a, b) =>
      b.requestedAt.getTime() - a.requestedAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
  );
}

/**
 * The environment the evidence was read on, checked against the project: one before production on a
 * project that deploys, and none on one that releases by merging change requests (REQ-63), whose
 * approval rests on each request's head rather than on a deployed reading.
 */
async function evidenceEnvironment(
  projectId: string,
  name: string | undefined,
): Promise<string | null> {
  const read = await readReleasePath(projectId);
  if (!read.ok) {
    throw refuseRelease(
      'RELEASE_APPROVAL_PATH_UNREADABLE',
      `the project document cannot be read as a release path (${read.reason}), so the environment the evidence names cannot be checked`,
    );
  }
  if (releaseThroughChangeRequests(read.path.document)) {
    if (name === undefined) return null;
    throw refuseRelease(
      'RELEASE_APPROVAL_EVIDENCE_ENVIRONMENT',
      `evidence names environment ${JSON.stringify(name)}, and this project releases by merging its change requests: nothing is deployed before the merge, so the approval rests on the requests' heads and names no environment. Send the evidence without \`environment\`.`,
      '/evidence/environment',
    );
  }
  // a promotion release (REQ-63 BC-11) rests on its request's head, judged where work lands
  const promotion =
    read.path.production !== null &&
    bindingOf(read.path.production) === null &&
    read.path.crossing !== null;
  if (name === undefined && promotion) return null;
  if (name === undefined) {
    throw refuseRelease(
      'RELEASE_APPROVAL_EVIDENCE_ENVIRONMENT',
      'evidence names no environment, and approval on this project rests on a reading from an environment before production: name the one it was read on.',
      '/evidence/environment',
    );
  }
  const envs = environmentsOf(read.path.document);
  const env = envs.find((e) => e.name === name);
  const before = envs.filter((e) => e.declaration.tier !== 'production').map((e) => e.name);
  if (!env || env.declaration.tier === 'production') {
    throw refuseRelease(
      'RELEASE_APPROVAL_EVIDENCE_ENVIRONMENT',
      `evidence names environment ${JSON.stringify(name)}, which ${env ? 'is production itself' : 'the project document does not declare'}; approval rests on a reading from an environment before production (declared: ${before.join(', ') || 'none'})`,
    );
  }
  return name;
}

async function runOf(runId: string) {
  const [run] = await db
    .select({
      projectId: pipelineRuns.projectId,
      status: pipelineRuns.status,
      releaseVersion: pipelineRuns.releaseVersion,
      releasedAt: pipelineRuns.releaseReleasedAt,
    })
    .from(pipelineRuns)
    .where(eq(pipelineRuns.id, runId))
    .limit(1);
  return run ?? null;
}

// approval is asked for while the run is still open and has shipped nothing; asking on a concluded run would record an approval nothing can act on
export async function requestApproval(input: {
  projectId: string;
  runId: string;
  userId: string;
  body: ApprovalRequest;
}): Promise<ApprovalView> {
  const { projectId, runId, userId, body } = input;
  const run = await runOf(runId);
  if (!run || run.projectId !== projectId) {
    throw notFound('release batch not found');
  }
  if (run.status !== 'running' || run.releasedAt !== null) {
    throw refuseRelease(
      'RELEASE_RUN_CONCLUDED',
      `release run ${runId} is ${run.releasedAt ? 'shipped' : run.status}; approval is asked for an open run before production`,
    );
  }
  const environment = await evidenceEnvironment(projectId, body.evidence.environment);
  const [row] = await db
    .insert(releaseApprovals)
    .values({
      projectId,
      runId,
      requestedByUser: userId,
      evidenceEnvironment: environment,
      evidenceCommit: body.evidence.commit,
      evidenceReading: body.evidence.reading,
      note: body.note ?? null,
    })
    .onConflictDoNothing()
    .returning();
  if (!row) {
    throw refuseRelease(
      'RELEASE_APPROVAL_PENDING',
      `release run ${runId} already has a request waiting for an admin; it is decided before another is asked`,
    );
  }
  const [view] = await approvalViews([row]);
  return view as ApprovalView;
}

export async function decideApproval(input: {
  projectId: string;
  runId: string;
  approvalId: string;
  userId: string;
  decision: Decision;
}): Promise<ApprovalView> {
  return decideApprovalBy({ ...input, by: { kind: 'person', userId: input.userId } });
}

/** `decideApproval` by either decider (`ReleaseDecider`), each recorded as itself. */
async function decideApprovalBy(input: {
  projectId: string;
  runId: string;
  approvalId: string;
  by: ReleaseDecider;
  decision: Decision;
}): Promise<ApprovalView> {
  const { projectId, runId, approvalId, by, decision } = input;
  await deciderRefusal(projectId, by);
  const carried =
    decision.decision === 'approve'
      ? await refuseIncompleteApproval(projectId, runId, approvalId, decision)
      : [];
  const row = await db.transaction(async (tx) => {
    const [decided] = await tx
      .update(releaseApprovals)
      .set({
        decision: decision.decision === 'approve' ? 'approved' : 'returned',
        ...deciderColumns(by),
        decidedAt: sql`now()`,
        reason: decision.reason?.trim() ?? null,
        carried,
      })
      .where(
        and(
          eq(releaseApprovals.id, approvalId),
          eq(releaseApprovals.runId, runId),
          eq(releaseApprovals.projectId, projectId),
          isNull(releaseApprovals.decision),
        ),
      )
      .returning();
    if (decided?.decision && decided.decidedAt) {
      await emitEvent(tx, 'release.approvalDecided', {
        projectId,
        runId,
        approvalId,
        decision: decided.decision,
        reason: decided.reason,
        carried: decided.carried,
        decidedBy: by.kind === 'person' ? by.userId : by.chatAccountId,
        ...(by.kind === 'chat' ? { decidedByName: by.name } : {}),
        decidedAt: decided.decidedAt.toISOString(),
      });
    }
    return decided;
  });
  if (!row) {
    const [held] = await db
      .select()
      .from(releaseApprovals)
      .where(and(eq(releaseApprovals.id, approvalId), eq(releaseApprovals.runId, runId)))
      .limit(1);
    if (!held || held.projectId !== projectId) {
      throw notFound(`run ${runId} holds no approval request ${approvalId}`);
    }
    throw refuseRelease(
      'RELEASE_APPROVAL_NOT_PENDING',
      `approval request ${approvalId} was already ${held.decision} at ${held.decidedAt?.toISOString()}; a request is decided once`,
    );
  }
  const [view] = await approvalViews([row]);
  return view as ApprovalView;
}

/**
 * The approval request waiting on the release cut as `version`, decided: the door that names a
 * release by its version, where a person reads it, rather than by its run and request ids. A version
 * nobody cut, or one with no request waiting, is refused by name; on a project that declares no
 * production, the draft itself is decided (`draft-approval.ts`).
 */
export async function decideApprovalOfVersion(input: {
  projectId: string;
  version: string;
  userId: string;
  decision: Decision;
}): Promise<ApprovalView | ReleaseDraftApprovalView> {
  return decideApprovalOfVersionBy({ ...input, by: { kind: 'person', userId: input.userId } });
}

/**
 * `decideApprovalOfVersion` by either decider: a decider a project admin declared by chat identity
 * (REQ-90 BC-15) decides it as that identity, its declaration checked by the caller that read it.
 */
export async function decideApprovalOfVersionBy(input: {
  projectId: string;
  version: string;
  by: ReleaseDecider;
  decision: Decision;
}): Promise<ApprovalView | ReleaseDraftApprovalView> {
  const { projectId, version } = input;
  const run = await runCutAs(projectId, version);
  // a project declaring no production cuts no run: its draft is what a listed approver decides (ISS-869)
  if (!run && (await draftNotApprovableWhy(projectId)) === null)
    return decideDraftApprovalBy({
      projectId,
      version,
      by: input.by,
      decision: input.decision,
    });
  if (!run) {
    throw refuseRelease(
      'RELEASE_VERSION_UNKNOWN',
      `${version} is not cut in this project, and only a cut release waits on an approval`,
      '/version',
    );
  }
  const pending = (await approvalsOfRuns([run.id])).find((a) => a.decision === null);
  if (!pending) {
    throw refuseRelease(
      'RELEASE_APPROVAL_NOT_PENDING',
      `release ${version} holds no approval request waiting on a decision: one is asked by the release run before its production act, and decided once`,
      '/version',
    );
  }
  return decideApprovalBy({
    projectId,
    runId: run.id,
    approvalId: pending.id,
    by: input.by,
    decision: input.decision,
  });
}

/**
 * An approval is judged by the release approval checklist (Requirement lifecycle r15
 * release_check): the requirements the release carries, each carried criterion's latest verdict on
 * the commit the request names, and the approver's reason. A gap refuses the approval, naming it;
 * an unproven criterion the approver carried by name is no gap (ISS-914), and is what this returns.
 */
async function refuseIncompleteApproval(
  projectId: string,
  runId: string,
  approvalId: string,
  decision: { reason?: string; carry?: Carry },
): Promise<ReleaseCarriedCriterion[]> {
  const [request] = await db
    .select({ commit: releaseApprovals.evidenceCommit })
    .from(releaseApprovals)
    .where(and(eq(releaseApprovals.id, approvalId), eq(releaseApprovals.runId, runId)))
    .limit(1);
  // a request this run does not hold is answered by the decision's own not-found below
  if (!request) return [];
  const judged = await approvalChecklistRefusals(
    projectId,
    runId,
    request.commit,
    decision.reason,
    decision.carry,
  );
  if (judged.refusals.length > 0) {
    const carryRefused = judged.refusals.some((r) => r.code.startsWith('RELEASE_CARRY_'));
    throw new RefusalError(
      judged.refusals,
      carryRefused ? 'RELEASE_REFUSED' : 'CHECKLIST_INCOMPLETE',
    );
  }
  return judged.carried;
}

/**
 * The refusal of a production act no approval allows, one text for every door that holds it: the
 * finish and the release run's deploy (`assertApprovalAllowsAttempt`, a run with none) and the
 * deploy door's run-less and issue deploys (`runId` null: no release run behind them to approve).
 * It names the approval needed and who gives it (ISS-1506).
 */
export function refuseApprovalRequired(
  projectId: string,
  runId: string | null,
  gate: Parameters<typeof gateSays>[0],
): RefusalError {
  const ask = `POST /api/projects/${projectId}/release-batches`;
  return refuseRelease(
    'RELEASE_APPROVAL_REQUIRED',
    runId
      ? `project ${projectId} requires release approval, and release run ${runId} has none: ask with ${ask}/${runId}/approvals and wait for an admin to approve it. ${gateSays(gate)}`
      : `project ${projectId} requires release approval, so a production deploy with no approved release run behind it is refused before anything is sent: cut a release batch with ${ask}, ask its approval with ${ask}/<runId>/approvals, wait for an admin to approve it, then deploy it by its pipelineRunId. ${gateSays(gate)}`,
  );
}

// an attempt on a run whose latest request is pending or returned is refused: the attempts of a release run are its production acts, and approval is what lets the master make them
// on a project whose document sets `release.approval.required`, a run with no approval is refused too, so the rule holds whether or not the master asked; who approved was gated by releases.approve when it was decided
// where the gate is not enforced, a pending request holds nothing; a returned one is a person's no and still holds
export async function assertApprovalAllowsAttempt(runId: string, projectId: string): Promise<void> {
  const [latest] = await db
    .select({
      decision: releaseApprovals.decision,
      reason: releaseApprovals.reason,
    })
    .from(releaseApprovals)
    .where(eq(releaseApprovals.runId, runId))
    .orderBy(desc(releaseApprovals.requestedAt), desc(releaseApprovals.id))
    .limit(1);
  const gate = await gateOf(projectId, 'release_approval');
  if (!latest) {
    if (gate.mode !== 'enforce') return recordUnapproved(runId, gate.mode);
    throw refuseApprovalRequired(projectId, runId, gate);
  }
  if (latest.decision === 'approved') return;
  // where gate release_approval is not enforced nobody's approval is owed, so a request the master
  // asked anyway does not hold the act while it waits (REQ-79 r6); a returned one still does
  if (latest.decision === null && gate.mode !== 'enforce')
    return recordUnapproved(runId, gate.mode);
  if (latest.decision === null) {
    throw refuseRelease(
      'RELEASE_AWAITING_APPROVAL',
      `release run ${runId} waits for an admin to approve it; no production act is recorded before the decision. The run is parked on that approval, holding its version and roster: end your turn and never abort it for this wait. The decision reaches this run, in this session or as a new release job on it (ISS-1253).`,
    );
  }
  throw refuseRelease(
    'RELEASE_APPROVAL_RETURNED',
    `release run ${runId} was returned (${latest.reason}); ask for approval again once that is answered`,
  );
}
