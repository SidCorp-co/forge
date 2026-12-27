import { type DesignStatus, WORKFLOW_DESIGN_MACHINE } from '@forge/contracts/design-status';
import { ISSUE_TERMINAL_STATUSES } from '@forge/contracts/issue-machine';
import type { Said } from '@forge/contracts/said';
import { and, asc, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { db, type Tx } from '../db/client.js';
import { rowsPerProject } from '../db/read-memo.js';
import { issues } from '../db/schema.js';
import {
  projectWorkflowDesigns,
  projectWorkflows,
  workflowBuilds,
} from '../db/schema-workflows.js';
import { lockXact } from '../lib/advisory-lock.js';
import { type KernelActor, type MoveChecklist, movedRow, transition } from '../lifecycle/index.js';
import type { DesignDecision } from './design.js';
import type { WorkflowWrite } from './schema.js';
import type { WorkflowWriter } from './service.js';

export interface StoredWorkflow {
  id: string;
  projectId: string;
  flow: string;
  kind: string;
  revision: number;
  document: unknown;
  designStatus: DesignStatus | null;
  designFingerprint: string | null;
  approvedRevision: number | null;
  writtenByUser: string;
  createdAt: Date;
  updatedAt: Date;
}

interface DesignState {
  designStatus: DesignStatus | null;
  designFingerprint: string;
  approvedRevision: number | null;
}

const columns = {
  id: projectWorkflows.id,
  projectId: projectWorkflows.projectId,
  flow: projectWorkflows.flow,
  kind: projectWorkflows.kind,
  revision: projectWorkflows.revision,
  document: projectWorkflows.document,
  designStatus: sql<DesignStatus | null>`${projectWorkflows.designStatus}`,
  designFingerprint: projectWorkflows.designFingerprint,
  approvedRevision: projectWorkflows.approvedRevision,
  writtenByUser: projectWorkflows.writtenByUser,
  createdAt: projectWorkflows.createdAt,
  updatedAt: projectWorkflows.updatedAt,
};

const values = (doc: WorkflowWrite) => ({
  projectId: doc.project,
  flow: doc.flow,
  kind: doc.kind,
  document: doc,
});

export async function lockWorkflows(tx: Tx, projectId: string): Promise<void> {
  await lockXact(tx, 'workflows', projectId);
}

export async function readWorkflow(tx: Tx, id: string): Promise<StoredWorkflow | null> {
  const [row] = await tx.select(columns).from(projectWorkflows).where(eq(projectWorkflows.id, id));
  return row ?? null;
}

/** The workflow drawing `flow` in the project, withdrawn or not: a flow names one workflow for ever. */
export async function workflowHolding(
  tx: Tx,
  projectId: string,
  flow: string,
): Promise<{ id: string; withdrawn: boolean } | null> {
  const [row] = await tx
    .select({ id: projectWorkflows.id, designStatus: projectWorkflows.designStatus })
    .from(projectWorkflows)
    .where(and(eq(projectWorkflows.projectId, projectId), eq(projectWorkflows.flow, flow)))
    .limit(1);
  return row ? { id: row.id, withdrawn: row.designStatus === 'withdrawn' } : null;
}

/**
 * A workflow the project still draws: every one but a design withdrawn before it was ever approved,
 * which no list, Needs you, base or re-pin reads. Its own read by id still answers it, as withdrawn.
 */
export const liveWorkflow = sql`${projectWorkflows.designStatus} IS DISTINCT FROM 'withdrawn'`;

/** The project's live workflows ({@link liveWorkflow}): what every project-wide read of its designs reads. */
export async function workflowsOf(tx: Tx, projectId: string): Promise<StoredWorkflow[]> {
  return tx
    .select(columns)
    .from(projectWorkflows)
    .where(and(eq(projectWorkflows.projectId, projectId), liveWorkflow))
    .orderBy(asc(projectWorkflows.kind), asc(projectWorkflows.flow));
}

/** {@link workflowsOf} outside a transaction, read once a request however many reads ask it. */
export function workflowsRead(projectId: string): Promise<StoredWorkflow[]> {
  // every project's asks before the quiet point are one read (ISS-1070 r6)
  return rowsPerProject(
    'workflows',
    projectId,
    (ids) =>
      db
        .select(columns)
        .from(projectWorkflows)
        .where(and(inArray(projectWorkflows.projectId, [...ids]), liveWorkflow))
        .orderBy(asc(projectWorkflows.kind), asc(projectWorkflows.flow)),
    (w) => w.projectId,
  );
}

export async function insertWorkflow(
  tx: Tx,
  doc: WorkflowWrite,
  userId: string,
  design: DesignState,
): Promise<StoredWorkflow> {
  const [row] = await tx
    .insert(projectWorkflows)
    .values({ ...values(doc), ...design, revision: 1, writtenByUser: userId })
    .returning(columns);
  if (!row) throw new Error('workflows: the insert returned no row');
  return row;
}

export async function replaceWorkflow(
  tx: Tx,
  input: {
    id: string;
    revision: number;
    doc: WorkflowWrite;
    userId: string;
    design: Omit<DesignState, 'designStatus'>;
  },
): Promise<StoredWorkflow> {
  const [row] = await tx
    .update(projectWorkflows)
    .set({
      ...values(input.doc),
      ...input.design,
      revision: input.revision + 1,
      writtenByUser: input.userId,
      updatedAt: sql`now()`,
    })
    .where(and(eq(projectWorkflows.id, input.id), eq(projectWorkflows.revision, input.revision)))
    .returning(columns);
  if (!row) throw new Error(`workflows: workflow ${input.id} moved under its own lock`);
  return row;
}

/** A design's approval state moves only through the kernel, recorded in kernel_transitions. */
export async function moveDesign(
  tx: Tx,
  id: string,
  from: DesignStatus | null,
  to: DesignStatus,
  how: {
    writer: WorkflowWriter;
    reason?: string | null;
    approvedRevision?: number;
    /** Who the ledger names, where it is not the writer: Forge's own approval of a pin-only revision. */
    actor?: KernelActor;
    /** The reader of the design's record, for an approve the workflow approval checklist judges. */
    checklist?: MoveChecklist<'workflow_design'>;
  },
): Promise<void> {
  const moved = await transition(tx, WORKFLOW_DESIGN_MACHINE, {
    to,
    ...(from === null ? {} : { expect: from }),
    set: { approvedRevision: how.approvedRevision, updatedAt: sql`now()` },
    where: eq(projectWorkflows.id, id),
    reason: how.reason ?? null,
    actor: how.actor ?? { type: 'user', id: how.writer.userId, agency: how.writer.agency },
    source: 'workflows',
    returning: ['id'],
    ...(how.checklist ? { checklist: how.checklist } : {}),
  });
  movedRow(moved);
}

export interface StoredDesign {
  workflowId: string;
  revision: number;
  document: unknown;
  proposedByUser: string;
  proposedAt: Date;
  decision: DesignDecision | null;
  decidedByUser: string | null;
  /** Who decided: a person names their user, Forge's kernel names none. */
  decidedKind: 'person' | 'kernel' | null;
  decidedAt: Date | null;
  reason: string | null;
  /** `reason` as said where Forge composed it; null where the decider wrote it. */
  reasonSays: Said | null;
  designIssueId: string | null;
  /** Why the writer changed the design; null on a revision written before it was kept. */
  changeReason: string | null;
}

export const designColumns = {
  workflowId: projectWorkflowDesigns.workflowId,
  revision: projectWorkflowDesigns.revision,
  document: projectWorkflowDesigns.document,
  proposedByUser: projectWorkflowDesigns.proposedByUser,
  proposedAt: projectWorkflowDesigns.proposedAt,
  decision: sql<DesignDecision | null>`${projectWorkflowDesigns.decision}`,
  decidedByUser: projectWorkflowDesigns.decidedByUser,
  decidedKind: projectWorkflowDesigns.decidedKind,
  decidedAt: projectWorkflowDesigns.decidedAt,
  reason: projectWorkflowDesigns.reason,
  reasonSays: projectWorkflowDesigns.reasonSays,
  designIssueId: projectWorkflowDesigns.designIssueId,
  changeReason: projectWorkflowDesigns.changeReason,
};

/**
 * The issue a new revision inherits, or, where it is no longer work, that issue with the revision
 * that named it (`revision`) and the newest revision, the one the write supersedes (`superseded`).
 */
export type InheritedDesignIssue =
  | { issueId: string | null }
  | {
      lapsed: {
        issueId: string;
        issSeq: number;
        status: string;
        revision: number;
        superseded: number;
        supersededRepin: boolean;
      };
    };

// A revision a write proposes again is drawn under the issue the latest revision to name one named,
// while that issue is still work: inheriting a closed one linked hop-access-decision r6 to ISS-38
// though it was drawn under ISS-64 (FB-54). The walk goes past revisions that name none, because
// those were stored with null after their issue closed (patient-data-flow r8, FB-54) or are re-pins,
// approved in the act that wrote them with no issue (`design-repin-service.ts`), and reading only the
// newest would let the next write through with none as well. Where that issue is closed or
// dropped the writer names the drawing issue, and the write is refused until it does
// (`design.ts:designIssueLapsedRefusal`); where no revision ever named one there is nothing to lose
// and none is inherited.
export async function designIssueToInherit(
  tx: Tx,
  workflowId: string,
): Promise<InheritedDesignIssue> {
  const designs = await designsOf(tx, workflowId);
  const named = designs.find((d) => d.designIssueId !== null);
  const prior = named?.designIssueId ?? null;
  if (!named || !prior) return { issueId: null };
  const [issue] = await tx
    .select({ status: issues.status, issSeq: issues.issSeq })
    .from(issues)
    .where(eq(issues.id, prior))
    .limit(1);
  if (!issue) return { issueId: null };
  if (!ISSUE_TERMINAL_STATUSES.includes(issue.status)) return { issueId: prior };
  const newest = designs[0] ?? named;
  return {
    lapsed: {
      issueId: prior,
      issSeq: issue.issSeq,
      status: issue.status,
      revision: named.revision,
      superseded: newest.revision,
      supersededRepin:
        newest.designIssueId === null && newest.reasonSays?.key === 'designs.reason.repinOnly',
    },
  };
}

/**
 * Re-names the issue a revision still waiting on its approver is drawn under (`propose { issue }` on a
 * proposed design): the revision's document and status stay as they are. Answers the issue it was
 * drawn under before, or null where it named none.
 */
export async function redrawDesign(
  tx: Tx,
  input: { workflowId: string; revision: number; designIssueId: string },
): Promise<{ before: string | null }> {
  const [row] = await tx
    .select({ designIssueId: projectWorkflowDesigns.designIssueId })
    .from(projectWorkflowDesigns)
    .where(
      and(
        eq(projectWorkflowDesigns.workflowId, input.workflowId),
        eq(projectWorkflowDesigns.revision, input.revision),
        sql`${projectWorkflowDesigns.decision} IS NULL`,
      ),
    )
    .for('update');
  if (!row) {
    throw new Error(
      `workflows: revision ${input.revision} of ${input.workflowId} is not waiting on its approver`,
    );
  }
  await tx
    .update(projectWorkflowDesigns)
    .set({ designIssueId: input.designIssueId })
    .where(
      and(
        eq(projectWorkflowDesigns.workflowId, input.workflowId),
        eq(projectWorkflowDesigns.revision, input.revision),
      ),
    );
  return { before: row.designIssueId };
}

export async function insertDesign(
  tx: Tx,
  input: {
    workflowId: string;
    revision: number;
    document: WorkflowWrite;
    userId: string;
    /** The issue the design is drawn under, named or inherited by the caller (`designIssueToInherit`). */
    designIssueId: string | null;
    /** Why the writer changed the design, where it said. */
    why?: string | null;
  },
): Promise<void> {
  await tx.insert(projectWorkflowDesigns).values({
    workflowId: input.workflowId,
    revision: input.revision,
    document: input.document,
    proposedByUser: input.userId,
    designIssueId: input.designIssueId,
    changeReason: input.why ?? null,
  });
}

/** Every revision put in front of the approver, newest first. */
export async function designsOf(tx: Tx, workflowId: string): Promise<StoredDesign[]> {
  return tx
    .select(designColumns)
    .from(projectWorkflowDesigns)
    .where(eq(projectWorkflowDesigns.workflowId, workflowId))
    .orderBy(desc(projectWorkflowDesigns.revision));
}

/** A design row at its workflow's approved revision or its newest: what {@link headDesignsOf} reads. */
export const isHeadDesign = or(
  eq(projectWorkflowDesigns.revision, projectWorkflows.approvedRevision),
  eq(
    projectWorkflowDesigns.revision,
    sql`(SELECT max(d2.revision) FROM project_workflow_designs d2 WHERE d2.workflow_id = ${projectWorkflowDesigns.workflowId})`,
  ),
);

/**
 * Each design of the project's approved revision and newest revision, the two a pin-only reading
 * compares; one statement for the project, never one per design.
 */
export async function headDesignsOf(tx: Tx, projectId: string): Promise<StoredDesign[]> {
  return tx
    .select(designColumns)
    .from(projectWorkflowDesigns)
    .innerJoin(projectWorkflows, eq(projectWorkflows.id, projectWorkflowDesigns.workflowId))
    .where(and(eq(projectWorkflows.projectId, projectId), isHeadDesign))
    .orderBy(asc(projectWorkflowDesigns.workflowId), desc(projectWorkflowDesigns.revision));
}

/** The reason on each workflow's latest decided revision, for those whose latest decision is a return. */
export async function returnReasonsOf(
  tx: Tx,
  workflowIds: readonly string[],
): Promise<Map<string, string>> {
  if (workflowIds.length === 0) return new Map();
  const rows = await tx
    .selectDistinctOn([projectWorkflowDesigns.workflowId], {
      workflowId: projectWorkflowDesigns.workflowId,
      decision: projectWorkflowDesigns.decision,
      reason: projectWorkflowDesigns.reason,
    })
    .from(projectWorkflowDesigns)
    .where(
      and(
        inArray(projectWorkflowDesigns.workflowId, [...workflowIds]),
        sql`${projectWorkflowDesigns.decision} IS NOT NULL`,
      ),
    )
    .orderBy(projectWorkflowDesigns.workflowId, desc(projectWorkflowDesigns.revision));
  return new Map(
    rows
      .filter((r) => r.decision === 'return' && r.reason)
      .map((r) => [r.workflowId, r.reason as string]),
  );
}

export async function decideDesign(
  tx: Tx,
  input: {
    workflowId: string;
    revision: number;
    decision: DesignDecision;
    /** The deciding person or agent: a design is never approved by itself (REQ-41 BC-23). */
    userId: string;
    reason: string | null;
    /** `reason` as said where Forge composed it; null where the decider wrote it. */
    reasonSays?: Said | null;
  },
): Promise<void> {
  await tx
    .update(projectWorkflowDesigns)
    .set({
      decision: input.decision,
      decidedByUser: input.userId,
      decidedKind: 'person',
      decidedAt: sql`now()`,
      reason: input.reason,
      reasonSays: input.reasonSays ?? null,
    })
    .where(
      and(
        eq(projectWorkflowDesigns.workflowId, input.workflowId),
        eq(projectWorkflowDesigns.revision, input.revision),
      ),
    );
}

interface StoredBuild {
  issueId: string;
  workflowId: string;
  issSeq: number;
  title: string;
  status: string;
  linkedAt: Date;
  stepIds: string[] | null;
  observedStepIds: string[] | null;
}

export async function buildsOf(tx: Tx, workflowIds: readonly string[]): Promise<StoredBuild[]> {
  if (workflowIds.length === 0) return [];
  return tx
    .select({
      issueId: workflowBuilds.issueId,
      workflowId: workflowBuilds.workflowId,
      issSeq: issues.issSeq,
      title: issues.title,
      status: issues.status,
      linkedAt: workflowBuilds.linkedAt,
      stepIds: workflowBuilds.stepIds,
      observedStepIds: workflowBuilds.observedStepIds,
    })
    .from(workflowBuilds)
    .innerJoin(issues, eq(issues.id, workflowBuilds.issueId))
    .where(inArray(workflowBuilds.workflowId, [...workflowIds]))
    .orderBy(asc(issues.issSeq));
}

export async function buildOfIssue(
  tx: Tx,
  issueId: string,
): Promise<{ workflowId: string } | null> {
  const [row] = await tx
    .select({ workflowId: workflowBuilds.workflowId })
    .from(workflowBuilds)
    .where(eq(workflowBuilds.issueId, issueId))
    .limit(1);
  return row ?? null;
}

export async function linkBuild(
  tx: Tx,
  input: {
    issueId: string;
    workflowId: string;
    projectId: string;
    userId: string;
    stepIds?: string[] | null;
    observedStepIds?: string[] | null;
  },
): Promise<void> {
  await tx.insert(workflowBuilds).values({
    issueId: input.issueId,
    workflowId: input.workflowId,
    projectId: input.projectId,
    linkedByUser: input.userId,
    stepIds: input.stepIds ?? null,
    observedStepIds: input.observedStepIds ?? null,
  });
}

export async function setBuildSteps(
  tx: Tx,
  issueId: string,
  set: { stepIds?: string[] | null; observedStepIds?: string[] | null },
) {
  await tx.update(workflowBuilds).set(set).where(eq(workflowBuilds.issueId, issueId));
}

/** Removes an issue's link to the workflow it builds; answers the link removed, or null where it held none to that workflow. */
export async function unlinkBuild(
  tx: Tx,
  issueId: string,
  workflowId: string,
): Promise<{ linkedAt: Date; linkedByUser: string } | null> {
  const [row] = await tx
    .delete(workflowBuilds)
    .where(and(eq(workflowBuilds.issueId, issueId), eq(workflowBuilds.workflowId, workflowId)))
    .returning({ linkedAt: workflowBuilds.linkedAt, linkedByUser: workflowBuilds.linkedByUser });
  return row ?? null;
}
