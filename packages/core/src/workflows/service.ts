import type { ActorAgency } from '@forge/contracts/permissions';
import {
  findTemplate,
  resolveProjectTemplates,
  type WorkflowTemplate,
} from '@forge/contracts/workflow-templates';
import { db, type Tx } from '../db/client.js';
import { activeIssuePrefix, resolveIssueRouteRef } from '../issues/index.js';
import { formatIssueRef } from '../lib/issue-ref.js';
import { userNames } from '../lib/people.js';
import { notFound } from '../middleware/route-errors.js';
import { permissionFactsOf, requireDeclaredOn } from '../permissions/index.js';
import { personGateOf, readProjectDocument, staleBase } from '../project-config/index.js';
import { bindRefusalsIn } from './bind-check.js';
import {
  designApproverRefusal,
  designFingerprint,
  designIssueLapsedRefusal,
  designStatusAfterWrite,
  withdrawnDetail,
} from './design.js';
import { baseRefusals, standingBaseRefusal } from './design-bases.js';
import { recordDecision } from './design-record.js';
import { requirementKeysOf } from './design-requirements.js';
import { designListReadingOf } from './design-standing.js';
import { readMasterDecidesDesigns } from './owed-designs.js';
import { reaskSupersededDesignQuestions } from './ports.js';
import {
  checkWorkflow,
  duplicateWorkflowRefusal,
  type EvidenceSource,
  parseWorkflow,
  type WorkflowRefusal,
  workflowIdentityRefusals,
} from './rules.js';
import { readStoredWorkflow, type WorkflowWrite } from './schema.js';
import {
  buildOfIssue,
  designIssueToInherit,
  insertDesign,
  insertWorkflow,
  lockWorkflows,
  moveDesign,
  readWorkflow,
  replaceWorkflow,
  returnReasonsOf,
  designsOf as revisionsOf,
  type StoredWorkflow,
  workflowHolding,
  workflowsOf,
} from './store.js';
import { type ProjectDesign, type ProjectDesigns, projectDesignOf } from './template-check.js';

export interface WorkflowWriter {
  userId: string;
  agency: ActorAgency;
}

export type WorkflowOutcome =
  | {
      ok: true;
      row: StoredWorkflow;
      document: WorkflowWrite;
      created: boolean;
      before?: WorkflowWrite;
      /** Why the `issue` a write named was not used: it proposed no design to draw under it. */
      issueUnused?: string;
    }
  | { ok: false; refusals: WorkflowRefusal[] };

/** Why a write naming an issue drew no revision under it; null where it proposed one. */
function issueUnusedBy(
  write:
    | { changed: false; revision: number }
    | { changed: true; proposes: boolean; draft: boolean },
  flow: string,
): string | null {
  if (!write.changed) {
    return `the document is unchanged from revision ${write.revision}, so nothing was written and no revision is drawn under the issue; to re-name the issue a waiting revision is drawn under, propose it again with \`issue\`.`;
  }
  if (write.proposes) return null;
  return write.draft
    ? `workflow ${flow} is a draft, so this write proposes no design and no revision is drawn under the issue; name it when proposing (POST .../design/propose with \`issue\`).`
    : `this write changes nothing in workflow ${flow}'s design, so it proposes no design and no revision is drawn under the issue.`;
}

const withIssueUnused = (named: string | undefined, why: string | null) =>
  named !== undefined && why !== null ? { issueUnused: why } : {};

export function storedWorkflow(row: StoredWorkflow): WorkflowWrite {
  const parsed = readStoredWorkflow(row.document);
  if (!parsed) {
    throw new Error(
      `workflows: stored workflow ${row.id} no longer parses at the version it names; the store holds a shape this core cannot read and it is not guessed at.`,
    );
  }
  return parsed;
}

/** What a write is checked against, from the project document: where its code lives (what an observation cites) and the templates it may draw in. */
export async function projectFactsOf(
  projectId: string,
): Promise<{ source: EvidenceSource; templates: WorkflowTemplate[] }> {
  const document = (await readProjectDocument(projectId))?.document;
  const source = document?.source;
  return {
    source:
      source?.type === 'storefront'
        ? { kind: 'storefront', provider: source.storefront.provider }
        : { kind: 'repo' },
    templates: resolveProjectTemplates(document?.workflows?.templates ?? []).templates,
  };
}

/** The templates a project may draw in: the built-ins, then its own. */
export async function templatesOf(projectId: string): Promise<{
  templates: WorkflowTemplate[];
  projectKeys: Set<string>;
}> {
  const document = (await readProjectDocument(projectId))?.document;
  const resolved = resolveProjectTemplates(document?.workflows?.templates ?? []);
  return { templates: resolved.templates, projectKeys: resolved.projectKeys };
}

/** The project's version 2 designs other than `flow`: what this one's refs resolve against, and what links to it. */
async function designsOf(
  tx: Tx,
  projectId: string,
  flow: string,
  templates: readonly WorkflowTemplate[],
): Promise<ProjectDesigns> {
  const rows = await workflowsOf(tx, projectId);
  const out = new Map<string, ProjectDesign>();
  for (const r of rows) {
    if (r.flow === flow) continue;
    const doc = readStoredWorkflow(r.document);
    const design = doc ? projectDesignOf(doc, templates) : null;
    if (design) out.set(r.flow, design);
  }
  return out;
}

const templateFor = (doc: WorkflowWrite, templates: readonly WorkflowTemplate[]) =>
  findTemplate(templates, doc.template);

export async function assertWriter(writer: WorkflowWriter, projectId: string): Promise<void> {
  await requireDeclaredOn(projectId, writer.userId, 'workflow-designs.write', 'writing a workflow');
}

export async function createWorkflow(input: {
  projectId: string;
  writer: WorkflowWriter;
  baseRevision: number | null;
  raw: unknown;
}): Promise<WorkflowOutcome> {
  const { projectId, writer, baseRevision, raw } = input;
  await assertWriter(writer, projectId);
  if (baseRevision !== null) {
    return {
      ok: false,
      refusals: [
        {
          code: 'STALE_BASE',
          path: '/baseRevision',
          detail: `this creates a workflow, which has no revision to base on; send baseRevision null, not ${baseRevision}.`,
        },
      ],
    };
  }
  const parsed = parseWorkflow(raw, projectId);
  if (!parsed.ok) return parsed;
  const doc = parsed.value;
  const facts = await projectFactsOf(projectId);
  return db.transaction(async (tx) => {
    await lockWorkflows(tx, projectId);
    const refusals = [
      ...checkWorkflow(doc, {
        templates: facts.templates,
        designs: await designsOf(tx, projectId, doc.flow, facts.templates),
      }),
      ...baseRefusals(doc, await workflowsOf(tx, projectId)),
      ...(await bindRefusalsIn(tx, doc)),
    ];
    if (refusals.length > 0) return { ok: false, refusals };
    const holding = await workflowHolding(tx, projectId, doc.flow);
    if (holding) return { ok: false, refusals: [duplicateWorkflowRefusal(doc.flow, holding)] };
    const row = await insertWorkflow(tx, doc, writer.userId, {
      designStatus: 'draft',
      designFingerprint: designFingerprint(doc, templateFor(doc, facts.templates)),
      approvedRevision: null,
    });
    return { ok: true, row, document: doc, created: true };
  });
}

/**
 * The issue a proposing write's revision is drawn under: the one it names, else the one it
 * inherits. Where the issue it would inherit is closed or dropped, the write is refused by name.
 */
export async function drawingIssueOf(
  tx: Tx,
  input: { projectId: string; workflowId: string; flow: string; named: string | undefined },
): Promise<{ issueId: string | null } | { refusal: ReturnType<typeof designIssueLapsedRefusal> }> {
  if (input.named !== undefined) return { issueId: input.named };
  const inherited = await designIssueToInherit(tx, input.workflowId);
  if ('issueId' in inherited) return inherited;
  const { issSeq, ...lapsed } = inherited.lapsed;
  const key = formatIssueRef(await activeIssuePrefix(input.projectId), issSeq);
  return { refusal: designIssueLapsedRefusal(input.flow, { ...lapsed, key }) };
}

async function issueOfProject(projectId: string, ref: string, userId: string): Promise<string> {
  const issue = await resolveIssueRouteRef(ref, projectId, userId);
  if (issue.projectId !== projectId) {
    throw notFound(`issue ${ref} is not an issue of project ${projectId}`);
  }
  return issue.id;
}

export async function updateWorkflow(input: {
  projectId: string;
  id: string;
  writer: WorkflowWriter;
  baseRevision: number | null;
  raw: unknown;
  /** The issue a write that proposes the design again is drawn under; absent, it is inherited while
   *  that issue is still work, and the write is refused where it is closed or dropped. */
  issue?: string | undefined;
  /** Why the design changed, kept on the revision this write draws (`design-log.ts`); absent, none is kept. */
  why?: string | undefined;
  /** The write is a room agent's own act on its project (`agent-door.ts`): its room's door admits it, no role does. */
  viaRoom?: true;
}): Promise<WorkflowOutcome> {
  const { projectId, id, writer, baseRevision, raw } = input;
  if (!input.viaRoom) await assertWriter(writer, projectId);
  const designIssueId = input.issue
    ? await issueOfProject(projectId, input.issue, writer.userId)
    : undefined;
  const parsed = parseWorkflow(raw, projectId);
  if (!parsed.ok) return parsed;
  const doc = parsed.value;
  const facts = await projectFactsOf(projectId);
  return db.transaction(async (tx) => {
    await lockWorkflows(tx, projectId);
    const row = await readWorkflow(tx, id);
    if (!row || row.projectId !== projectId) {
      throw notFound(`project ${projectId} holds no workflow ${id}`);
    }
    if (row.designStatus === 'withdrawn') {
      return {
        ok: false,
        refusals: [
          {
            code: 'WORKFLOW_DESIGN_WITHDRAWN',
            path: '/design/status',
            detail: withdrawnDetail(row.flow),
          },
        ],
      };
    }
    if (row.revision !== baseRevision) {
      return { ok: false, refusals: [staleBase(baseRevision, row.revision)] };
    }
    const stored = storedWorkflow(row);
    const refusals = [
      ...workflowIdentityRefusals(stored, doc),
      ...checkWorkflow(doc, {
        templates: facts.templates,
        designs: await designsOf(tx, projectId, doc.flow, facts.templates),
      }),
      ...baseRefusals(doc, await workflowsOf(tx, projectId)),
      ...(await bindRefusalsIn(tx, doc)),
      ...(designIssueId && (await buildOfIssue(tx, designIssueId))?.workflowId === id
        ? [
            {
              code: 'WORKFLOW_DESIGN_ISSUE_IS_BUILD' as const,
              path: '/issue',
              detail: `${input.issue} builds workflow ${row.flow}, so it cannot be the issue the design is drawn under; name the issue that draws it.`,
            },
          ]
        : []),
    ];
    if (refusals.length > 0) return { ok: false, refusals };
    if (JSON.stringify(stored) === JSON.stringify(doc)) {
      return {
        ok: true,
        row,
        document: stored,
        before: stored,
        created: false,
        ...withIssueUnused(
          designIssueId,
          issueUnusedBy({ changed: false, revision: row.revision }, row.flow),
        ),
      };
    }
    const fingerprint = designFingerprint(doc, templateFor(doc, facts.templates));
    const design = designStatusAfterWrite(row.designStatus, row.designFingerprint !== fingerprint);
    const drawing = design.proposes
      ? await drawingIssueOf(tx, {
          projectId,
          workflowId: id,
          flow: row.flow,
          named: designIssueId,
        })
      : null;
    // a room agent's edit is live at once (REQ-116): nobody is left to return it, so a lapsed drawing issue refuses nothing
    const live = input.viaRoom === true && design.proposes;
    if (drawing && 'refusal' in drawing && !live) {
      return { ok: false, refusals: [drawing.refusal] };
    }
    const drawnUnder = drawing && 'issueId' in drawing ? drawing.issueId : null;
    const next = await replaceWorkflow(tx, {
      id,
      revision: row.revision,
      doc,
      userId: writer.userId,
      design: { designFingerprint: fingerprint, approvedRevision: row.approvedRevision },
    });
    if (design.proposes && row.designStatus !== 'proposed') {
      await moveDesign(tx, id, row.designStatus, 'proposed', { writer });
    }
    // read before the insert: while the design stands proposed, the latest revision is the one
    // still waiting on its approver, and this write supersedes it undecided
    const waiting =
      design.proposes && row.designStatus === 'proposed'
        ? ((await revisionsOf(tx, id))[0]?.revision ?? null)
        : null;
    if (drawing) {
      await insertDesign(tx, {
        workflowId: id,
        revision: next.revision,
        document: doc,
        userId: writer.userId,
        designIssueId: drawnUnder,
        why: input.why?.trim() || null,
      });
    }
    if (waiting !== null) {
      await reaskSupersededDesignQuestions(tx, {
        workflowId: id,
        superseded: waiting,
        revision: next.revision,
        flow: doc.flow,
        by: writer.userId,
        actor: { type: 'user', id: writer.userId, agency: writer.agency },
      });
    }
    // the one approval path, decided by the writer: the log names who wrote and approved it, and the
    // reason says no approver stood between (the kernel's own guards judge the move, as for a person's)
    if (live && drawing) {
      await recordDecision(tx, {
        projectId,
        row: { id, flow: row.flow, designStatus: 'proposed' },
        designIssueId: drawnUnder,
        revision: next.revision,
        decision: 'approve',
        reason:
          input.why?.trim() ||
          'the room agent edited this design; it is live at once, with no approver',
        decider: writer,
      });
    }
    return {
      ok: true,
      row: live
        ? { ...next, designStatus: 'approved', approvedRevision: next.revision }
        : { ...next, designStatus: design.status },
      document: doc,
      before: stored,
      created: false,
      ...withIssueUnused(
        designIssueId,
        issueUnusedBy(
          {
            changed: true,
            proposes: design.proposes,
            draft: row.designStatus === null || row.designStatus === 'draft',
          },
          row.flow,
        ),
      ),
    };
  });
}

export function workflowView(
  row: StoredWorkflow,
  document: WorkflowWrite,
  writerName?: string,
  returnReason?: string | null,
) {
  return {
    // the id every write door under `/workflows/:workflow` takes, named on the row as the summary view names it
    workflowId: row.id,
    revision: row.revision,
    writer: row.writtenByUser,
    writerName: writerName ?? row.writtenByUser,
    design: {
      status: row.designStatus,
      approvedRevision: row.approvedRevision,
      ...(row.designStatus === 'returned' ? { returnReason: returnReason ?? null } : {}),
    },
    document: {
      ...document,
      id: row.id,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    },
  };
}

/** A write's answer: its view with the writer named as the list and the single read name it (debt 87b0f758). */
export async function writtenWorkflowView(row: StoredWorkflow, document: WorkflowWrite) {
  const names = await userNames([row.writtenByUser]);
  return workflowView(row, document, names.get(row.writtenByUser));
}

async function mayDecideDesigns(userId: string, projectId: string): Promise<boolean> {
  return (
    designApproverRefusal(
      await permissionFactsOf(userId, projectId),
      await personGateOf(projectId, 'designs'),
    ) === null
  );
}

function listedView(
  row: StoredWorkflow,
  decides: { canDecide: boolean; masterDecides: boolean },
  writerName: string | undefined,
  returnReason: string | null | undefined,
  held: readonly StoredWorkflow[],
  requirements: readonly string[],
) {
  const view = workflowView(row, storedWorkflow(row), writerName, returnReason);
  const reading = designListReadingOf(
    {
      status: row.designStatus,
      proposedRevision: row.designStatus === 'proposed' ? row.revision : null,
      approvedRevision: row.approvedRevision,
      latest: { revision: row.revision, author: view.writerName },
      ...decides,
      baseUnapproved:
        row.designStatus === 'proposed'
          ? standingBaseRefusal(row.revision, row.document, held)
          : null,
    },
    row.revision,
  );
  // the linked requirement keys, so the list names each design's requirement (REQ-10 BC-13)
  return { ...view, requirements, design: { ...view.design, ...reading } };
}

/** The list and the single read answer one view: writer name, return reason and the viewer's acts. */
async function listedViews(userId: string, projectId: string, rows: readonly StoredWorkflow[]) {
  const [names, reasons, canDecide, masterDecides, held, requirements] = await Promise.all([
    userNames(rows.map((r) => r.writtenByUser)),
    returnReasonsOf(
      db,
      rows.filter((r) => r.designStatus === 'returned').map((r) => r.id),
    ),
    mayDecideDesigns(userId, projectId),
    readMasterDecidesDesigns(projectId),
    rows.some((r) => r.designStatus === 'proposed') ? workflowsOf(db, projectId) : [],
    requirementKeysOf(rows.map((r) => r.id)),
  ]);
  return rows.map((row) =>
    listedView(
      row,
      { canDecide, masterDecides },
      names.get(row.writtenByUser),
      reasons.get(row.id),
      held,
      requirements.get(row.id) ?? [],
    ),
  );
}

export async function listWorkflowsAs(userId: string, projectId: string) {
  await requireDeclaredOn(projectId, userId, 'project.read');
  return listedViews(userId, projectId, await workflowsOf(db, projectId));
}

export async function readWorkflowAs(userId: string, projectId: string, id: string) {
  await requireDeclaredOn(projectId, userId, 'project.read');
  const row = await readWorkflow(db, id);
  if (!row || row.projectId !== projectId) {
    throw notFound(`project ${projectId} holds no workflow ${id}`);
  }
  const [view] = await listedViews(userId, projectId, [row]);
  return view;
}
