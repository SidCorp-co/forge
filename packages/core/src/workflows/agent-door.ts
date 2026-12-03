// The room agent's own door to its project's workflow designs (ISS-1545, REQ-116 BC-1 to BC-3): it reads
// the designs and the log of one's revisions, and writes a change to one with why. It is the design's own
// service, `service.ts:updateWorkflow`, so an edit is the one write every writer makes: a change to the
// flow's logic is proposed in that write, and the revision it draws is the log entry, with who wrote it,
// when, why and what changed. Who decides a proposed design is the project's `approvals.designs`, which
// this door neither takes nor gives (the owner's own `workflow.approve` stays his, `support/owner-act`).

import { db } from '../db/client.js';
import { RefusalError } from '../lib/refusal.js';
import { requireDeclaredOn } from '../permissions/index.js';
import { type WorkflowLogEntry, workflowLogOf } from './design-log.js';
import { readBackOf } from './read-back.js';
import { storedWorkflow, updateWorkflow, type WorkflowWriter } from './service.js';
import { designsOf, type StoredWorkflow, workflowsOf } from './store.js';

/** One design as a list holds it. */
export interface AgentDesignRow {
  flow: string;
  title: string;
  kind: string;
  /** The revision the working document stands at, the one a change is written against. */
  revision: number;
  status: string | null;
  approvedRevision: number | null;
}

const rowOf = (w: StoredWorkflow): AgentDesignRow => ({
  flow: w.flow,
  title: storedWorkflow(w).title,
  kind: w.kind,
  revision: w.revision,
  status: w.designStatus,
  approvedRevision: w.approvedRevision,
});

const liveDesign = async (projectId: string, flow: string) =>
  (await workflowsOf(db, projectId)).find((w) => w.flow === flow) ?? null;

/** The project's live designs. */
export async function listDesignsForAgent(
  actor: WorkflowWriter,
  projectId: string,
): Promise<AgentDesignRow[]> {
  await requireDeclaredOn(projectId, actor.userId, 'project.read');
  return (await workflowsOf(db, projectId)).map(rowOf);
}

/** One design with its working document and the log of its revisions, newest first; null where the project draws no such flow. */
export async function readDesignForAgent(
  actor: WorkflowWriter,
  projectId: string,
  flow: string,
): Promise<(AgentDesignRow & { document: unknown; log: WorkflowLogEntry[] }) | null> {
  await requireDeclaredOn(projectId, actor.userId, 'project.read');
  const row = await liveDesign(projectId, flow);
  if (!row) return null;
  return {
    ...rowOf(row),
    document: storedWorkflow(row),
    log: await workflowLogOf(await designsOf(db, row.id)),
  };
}

export interface AgentEditResult extends AgentDesignRow {
  /** Whether the write changed the design: false where it read as the stored one, and nothing was written. */
  changed: boolean;
  /** The log entry this write made; null where it made none, and `unlogged` says why. */
  entry: WorkflowLogEntry | null;
  unlogged: string | null;
}

/**
 * A change to a design, written against the revision read. Null where the project draws no such flow;
 * a refusal of the design's own service is thrown whole, by its code.
 */
export async function editDesignForAgent(input: {
  actor: WorkflowWriter;
  projectId: string;
  flow: string;
  baseRevision: number;
  document: Record<string, unknown>;
  why: string;
  issue?: string | undefined;
}): Promise<AgentEditResult | null> {
  const { actor, projectId } = input;
  const found = await liveDesign(projectId, input.flow);
  if (!found) return null;
  // a document read from the design carries the stamps the server owns: dropped, as a PUT drops them
  const body = readBackOf({ baseRevision: input.baseRevision, document: input.document }, found.id);
  if (!body.ok) throw new RefusalError(body.refusals, 'WORKFLOW_REFUSED');
  const out = await updateWorkflow({
    projectId,
    id: found.id,
    writer: actor,
    baseRevision: input.baseRevision,
    raw: body.document,
    why: input.why,
    ...(input.issue ? { issue: input.issue } : {}),
  });
  if (!out.ok) throw new RefusalError(out.refusals, 'WORKFLOW_REFUSED');
  const changed = out.row.revision !== input.baseRevision;
  const log = changed ? await workflowLogOf(await designsOf(db, found.id)) : [];
  const entry = log.find((e) => e.revision === out.row.revision) ?? null;
  const unlogged = !changed
    ? `the document reads as revision ${input.baseRevision} already, so nothing was written and no entry was made`
    : entry
      ? null
      : `workflow ${input.flow} is a draft, or this change leaves its design as it was, so no revision was put to its approver and the log holds no entry for it; the working document stands at revision ${out.row.revision}`;
  return { ...rowOf(out.row), changed, entry, unlogged };
}
