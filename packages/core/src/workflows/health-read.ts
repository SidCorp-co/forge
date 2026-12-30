import {
  emptyHealthCounts,
  rewriteThresholdOf,
  type WorkflowHealth,
  type WorkflowHealthSummary,
} from '@forge/contracts/workflow-health';
import { resolveProjectTemplates } from '@forge/contracts/workflow-templates';
import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { idList } from '../db/raw-sql.js';
import {
  idOfParts,
  memoizedPerId,
  onePerProject,
  partsOf,
  rowsPerProject,
} from '../db/read-memo.js';
import { notFound } from '../middleware/route-errors.js';
import { permissionFactsOf, requireDeclaredOn } from '../permissions/index.js';
import { personGateOf, readProjectDocument } from '../project-config/index.js';
import { designApproverRefusal } from './design.js';
import { standingBaseRefusal } from './design-bases.js';
import { designWaitingOn } from './design-standing.js';
import {
  buildsOf,
  contractPinsOf,
  criteriaOf,
  type DesignRow,
  date,
  decisionsOf,
  designRowsOf,
  observationOf,
  rowsOf,
  suggestionsOf,
} from './health-inputs.js';
import { type HealthViewer, openFeedbackOf } from './health-ports.js';
import { deriveHealth, type HealthFacts, type PlannedTarget } from './health-rules.js';
import { readMasterDecidesDesigns } from './owed-designs.js';
import { rootedOfAll } from './rooted.js';
import { readStoredWorkflow } from './schema.js';
import { liveWorkflow, type workflowsOf, workflowsRead } from './store.js';
import { templateOf } from './template-check.js';

interface WorkflowRow {
  id: string;
  flow: string;
  revision: number;
  approved_revision: number | null;
  design_status: string | null;
  document: unknown;
}

/** What every design of one project shares: the viewer's acts, the project's slug, settings and feedback. */
interface ProjectHealthContext {
  projectId: string;
  slug: string;
  viewer: HealthViewer;
  canDecide: boolean;
  /** Whether the project's master decides its designs (`design-standing.ts:masterDecidesDesigns`). */
  masterDecides: boolean;
  threshold: HealthFacts['threshold'];
  templates: ReturnType<typeof resolveProjectTemplates>['templates'];
  feedback: Awaited<ReturnType<typeof openFeedbackOf>>;
  names: Map<string, { name: string | null }>;
  held: Awaited<ReturnType<typeof workflowsOf>>;
}

async function contextOf(projectId: string, viewer: HealthViewer): Promise<ProjectHealthContext> {
  const [doc, slugRow, feedback, facts, held, masterDecides] = await Promise.all([
    readProjectDocument(projectId),
    // every project's asks before the quiet point are one read (ISS-1070 r6)
    onePerProject('projectSlug', projectId, async (ids) => {
      const rows = rowsOf<{ id: string; slug: string }>(
        await db.execute(sql`SELECT id, slug FROM projects WHERE id IN (${idList(ids)})`),
      );
      return new Map(rows.map((r) => [r.id, r.slug]));
    }),
    openFeedbackOf(viewer, projectId),
    permissionFactsOf(viewer.userId, projectId),
    workflowsRead(projectId),
    readMasterDecidesDesigns(projectId),
  ]);
  const workflows = doc?.document.workflows;
  return {
    projectId,
    slug: slugRow ?? projectId,
    viewer,
    canDecide: designApproverRefusal(facts, await personGateOf(projectId, 'designs')) === null,
    masterDecides,
    threshold: rewriteThresholdOf(workflows?.rewriteThreshold),
    templates: resolveProjectTemplates(workflows?.templates ?? []).templates,
    feedback,
    names: new Map(),
    held,
  };
}

/** What `healthOfRow` reads for one design, each read once for every design asked about. */
interface HealthInputs {
  designs: DesignRow[];
  criteria: HealthFacts['criteria'];
  contractPins: HealthFacts['contractPins'];
  suggestions: HealthFacts['suggestions'];
  builds: HealthFacts['builds'];
  observation: HealthFacts['observation'];
  decisions: HealthFacts['decisions'];
  rooted: HealthFacts['rooted'];
}

async function inputsOf(
  viewer: HealthViewer,
  projectId: string,
  rows: readonly WorkflowRow[],
): Promise<(w: WorkflowRow) => HealthInputs> {
  const ids = rows.map((w) => w.id);
  // each input by design, every project's designs asked before a read's quiet point in one
  // statement (`db/read-memo.ts:memoizedPerId`): each project's health read its own (ISS-1070 r8)
  const across = <V>(key: string, read: (some: readonly string[]) => Promise<Map<string, V>>) =>
    memoizedPerId(`workflowHealth:${key}`, ids, read);
  // the rooted view reads the approved revision its design row holds, carried in the id it is asked by
  const approvedOf = (w: WorkflowRow) => idOfParts(w.id, String(w.approved_revision ?? ''));
  const [designs, criteria, contractPins, suggestions, builds, observation, decisions, rooted] =
    await Promise.all([
      across('designs', designRowsOf),
      across('criteria', criteriaOf),
      across('contractPins', contractPinsOf),
      across('suggestions', suggestionsOf),
      buildsOf(viewer, projectId, ids),
      across('observation', observationOf),
      across('decisions', decisionsOf),
      memoizedPerId('workflowHealth:rooted', rows.map(approvedOf), async (some) => {
        const asked = some.map((part) => {
          const [id, approved] = partsOf(part) as [string, string];
          return { id, approvedRevision: approved === '' ? null : Number(approved) };
        });
        const read = await rootedOfAll(db, asked);
        return new Map(asked.map((w, i) => [some[i] as string, read.get(w.id)]));
      }).then(
        (held) =>
          new Map(
            rows.flatMap((w) => {
              const view = held.get(approvedOf(w));
              return view ? [[w.id, view] as const] : [];
            }),
          ),
      ),
    ]);
  return (w) => {
    const of = <T>(read: Map<string, T>): T => {
      if (!read.has(w.id)) {
        throw new Error(`workflow health: ${w.id} was read for its design and not answered`);
      }
      return read.get(w.id) as T;
    };
    return {
      designs: of(designs),
      criteria: of(criteria),
      contractPins: of(contractPins),
      suggestions: of(suggestions),
      builds: of(builds),
      observation: of(observation),
      decisions: of(decisions),
      rooted: of(rooted),
    };
  };
}

export function revisionOf(d: DesignRow): HealthFacts['revisions'][number] {
  let parsed: ReturnType<typeof readStoredWorkflow> | undefined;
  return {
    revision: Number(d.revision),
    get document() {
      if (parsed === undefined) parsed = readStoredWorkflow(d.document);
      return parsed;
    },
    decidedAt: d.decision === 'approved' ? date(d.decided_at) : null,
  };
}

function healthOfRow(
  ctx: ProjectHealthContext,
  w: WorkflowRow,
  inputs: HealthInputs,
): WorkflowHealth {
  const { designs, criteria, contractPins, suggestions, builds, observation, decisions, rooted } =
    inputs;
  const head = readStoredWorkflow(w.document);
  const open =
    w.design_status === 'proposed'
      ? designs.find((d) => d.revision === w.revision && d.decision === null)
      : undefined;
  const openDoc = open ? readStoredWorkflow(open.document) : null;
  const found = head ? templateOf(head, ctx.templates) : null;
  const facts: HealthFacts = {
    now: new Date(),
    workflowId: w.id,
    flow: w.flow,
    projectSlug: ctx.slug,
    head: { revision: w.revision, document: head },
    approvedRevision: w.approved_revision,
    revisions: designs.map(revisionOf),
    proposed:
      open && openDoc
        ? {
            revision: Number(open.revision),
            document: openDoc,
            proposedAt: new Date(open.proposed_at),
            waitingOn: designWaitingOn({
              status: 'proposed',
              proposedRevision: Number(open.revision),
              approvedRevision: w.approved_revision,
              latest: { revision: w.revision, author: null },
              canDecide: ctx.canDecide,
              masterDecides: ctx.masterDecides,
              baseUnapproved: standingBaseRefusal(Number(open.revision), open.document, ctx.held),
            }),
          }
        : null,
    lastProposedAt: designs.reduce<Date | null>((at, d) => {
      const p = new Date(d.proposed_at);
      return !at || p > at ? p : at;
    }, null),
    template: found?.ok ? found.template : null,
    criteria,
    contractPins,
    feedback: ctx.feedback
      .filter((f) => f.target.type === 'workflow' && f.target.key === w.flow)
      .map((f) => {
        const n = f.target.node;
        const target: PlannedTarget | null = !n
          ? null
          : 'step' in n
            ? { kind: 'step', step: n.step }
            : { kind: 'edge', from: n.edge.from, to: n.edge.to, label: n.edge.label ?? null };
        return {
          key: f.key,
          title: f.title,
          target,
          waitingOn: f.waitingOn,
          createdAt: new Date(f.createdAt),
        };
      }),
    suggestions,
    builds,
    observation,
    decisions,
    threshold: ctx.threshold,
    rooted,
  };
  return deriveHealth(facts);
}

async function workflowRowsOf(projectId: string, ref?: string): Promise<WorkflowRow[]> {
  // the project-wide read is the list's and Needs you's: a withdrawn design is in neither; one asked
  // for by id or flow is still answered
  const where =
    ref === undefined
      ? liveWorkflow
      : /^[0-9a-f-]{36}$/i.test(ref)
        ? sql`id = ${ref}`
        : sql`flow = ${ref.trim()}`;
  if (ref === undefined) {
    // every project's asks before the quiet point are one read (ISS-1070 r6)
    return rowsPerProject(
      'workflowRows',
      projectId,
      async (ids) =>
        rowsOf<WorkflowRow & { project_id: string }>(
          await db.execute(sql`
            SELECT id, flow, revision, approved_revision, design_status, document, project_id
              FROM project_workflows WHERE project_id IN (${idList(ids)}) AND ${where}
             ORDER BY flow`),
        ),
      (r) => r.project_id,
    ).then((rows) => rows.map(({ project_id: _p, ...r }) => r));
  }
  return rowsOf<WorkflowRow>(
    await db.execute(sql`
      SELECT id, flow, revision, approved_revision, design_status, document
        FROM project_workflows WHERE project_id = ${projectId} AND ${where}
       ORDER BY flow`),
  );
}

/** `GET /api/projects/:id/workflows/:workflow/health`. */
export async function readWorkflowHealthAs(
  viewer: HealthViewer,
  projectId: string,
  workflow: string,
): Promise<WorkflowHealth> {
  await requireDeclaredOn(projectId, viewer.userId, 'project.read');
  const [row] = await workflowRowsOf(projectId, workflow);
  if (!row) throw notFound(`project ${projectId} holds no workflow ${workflow}`);
  const [ctx, inputs] = await Promise.all([
    contextOf(projectId, viewer),
    inputsOf(viewer, projectId, [row]),
  ]);
  return healthOfRow(ctx, row, inputs(row));
}

export function summaryOfHealth(h: WorkflowHealth): WorkflowHealthSummary {
  return {
    counts: h.counts,
    needsYou: h.needsYou,
    workflowLevelOnly: h.markers.length > 0 && h.markers.every((m) => m.target.kind === 'workflow'),
    observed: h.observation !== null,
    reconciled: h.reconciliation.state === 'reconciled',
  };
}

export const noHealthSummary = (): WorkflowHealthSummary => ({
  counts: emptyHealthCounts(),
  needsYou: 0,
  workflowLevelOnly: false,
  observed: false,
  reconciled: false,
});

/** Every design's health of one project, by workflow id: what the workflows list and Needs you read. */
export async function projectHealthAs(
  viewer: HealthViewer,
  projectId: string,
): Promise<Map<string, WorkflowHealth>> {
  await requireDeclaredOn(projectId, viewer.userId, 'project.read');
  const read = workflowRowsOf(projectId);
  const [ctx, rows, inputs] = await Promise.all([
    contextOf(projectId, viewer),
    read,
    read.then((rows) => inputsOf(viewer, projectId, rows)),
  ]);
  return new Map(rows.map((r) => [r.id, healthOfRow(ctx, r, inputs(r))]));
}
