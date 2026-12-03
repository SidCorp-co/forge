// The log of a workflow's design, read like a commit history (ISS-1545, REQ-116 BC-3): each revision
// kept in `project_workflow_designs` is one entry, naming who wrote it, when, why and what it changed,
// from what to what. It is a read over the revisions the design already keeps: no second store, so an
// edit cannot be written without its entry and an entry cannot outlive the revision it describes.

import { peopleOf } from '../lib/people.js';
import { canonicalJson } from './design.js';
import { edgeKey } from './design-diff.js';
import {
  readStoredWorkflow,
  type WorkflowEdge,
  type WorkflowStepV2,
  type WorkflowWrite,
} from './schema.js';
import type { StoredDesign } from './store.js';

/** One field of the design that changed, as it read before and as it reads now. */
export interface FieldChange {
  field: string;
  from: unknown;
  to: unknown;
}

/** What one revision changes against the one before it, step by step, line by line, and in the design's own header. */
export interface DesignChange {
  header: FieldChange[];
  steps: {
    added: { id: string; title: string }[];
    removed: { id: string; title: string }[];
    changed: { id: string; title: string; fields: FieldChange[] }[];
  };
  edges: {
    added: string[];
    removed: string[];
    changed: { edge: string; from: unknown; to: unknown }[];
  };
}

export interface WorkflowLogEntry {
  /** The revision this entry is, and the one it is read against; `from` is null on the first. */
  revision: number;
  from: number | null;
  by: { id: string; name: string; kind: 'human' | 'agent' | null };
  at: string;
  /** Why the writer changed the design; null where it said none (a revision written before it was kept). */
  why: string | null;
  /** What changed; null where either document no longer reads as a design. */
  change: DesignChange | null;
  /** Where the revision stands with the approver, as its decision records it. */
  decision: string | null;
}

const same = (a: unknown, b: unknown) => canonicalJson(a ?? null) === canonicalJson(b ?? null);

const stepName = (s: WorkflowStepV2) => s.node?.label ?? s.title ?? s.id;

const HEADER_FIELDS = [
  'kind',
  'title',
  'summary',
  'template',
  'lanes',
  'personas',
  'basedOn',
] as const;
const STEP_FIELDS = ['title', 'does', 'after', 'node'] as const;

function fieldChanges<T extends object>(
  before: T,
  after: T,
  fields: readonly (keyof T & string)[],
): FieldChange[] {
  return fields
    .filter((f) => !same(before[f], after[f]))
    .map((f) => ({ field: f, from: before[f] ?? null, to: after[f] ?? null }));
}

/** What `after` changes against `before`; `before` null is the first revision, which adds everything it holds. */
export function designChangeOf(before: WorkflowWrite | null, after: WorkflowWrite): DesignChange {
  const was = new Map((before?.steps ?? []).map((s) => [s.id, s]));
  const now = new Map(after.steps.map((s) => [s.id, s]));
  const steps: DesignChange['steps'] = { added: [], removed: [], changed: [] };
  for (const s of after.steps) {
    const old = was.get(s.id);
    if (!old) steps.added.push({ id: s.id, title: stepName(s) });
    else {
      const fields = fieldChanges<WorkflowStepV2>(old, s, STEP_FIELDS);
      if (fields.length > 0) steps.changed.push({ id: s.id, title: stepName(s), fields });
    }
  }
  for (const s of before?.steps ?? []) {
    if (!now.has(s.id)) steps.removed.push({ id: s.id, title: stepName(s) });
  }
  const edgesOf = (w: WorkflowWrite | null) =>
    new Map<string, WorkflowEdge>((w?.edges ?? []).map((e) => [edgeKey(e.from, e.to), e]));
  const oldEdges = edgesOf(before);
  const newEdges = edgesOf(after);
  const edges: DesignChange['edges'] = { added: [], removed: [], changed: [] };
  for (const [key, e] of newEdges) {
    const old = oldEdges.get(key);
    if (!old) edges.added.push(key);
    else if (!same(old, e)) edges.changed.push({ edge: key, from: old, to: e });
  }
  for (const key of oldEdges.keys()) if (!newEdges.has(key)) edges.removed.push(key);
  return {
    header: before ? fieldChanges<WorkflowWrite>(before, after, HEADER_FIELDS) : [],
    steps,
    edges,
  };
}

/**
 * The log of a design's revisions, newest first: who wrote each, when, why, and what it changed against
 * the revision before it. `designs` is the revisions newest first, as `store.ts:designsOf` reads them.
 */
export async function workflowLogOf(designs: readonly StoredDesign[]): Promise<WorkflowLogEntry[]> {
  const people = await peopleOf(designs.map((d) => d.proposedByUser));
  return designs.map((d, at) => {
    const earlier = designs[at + 1];
    const after = readStoredWorkflow(d.document);
    const before = earlier ? readStoredWorkflow(earlier.document) : null;
    const who = people.get(d.proposedByUser);
    return {
      revision: d.revision,
      from: earlier?.revision ?? null,
      by: { id: d.proposedByUser, name: who?.name ?? d.proposedByUser, kind: who?.kind ?? null },
      at: d.proposedAt.toISOString(),
      why: d.changeReason,
      change: after && (earlier === undefined || before) ? designChangeOf(before, after) : null,
      decision: d.decision,
    };
  });
}
