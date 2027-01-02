import { describe, expect, it } from 'vitest';
import type { DesignView } from './design-service.js';
import { designReadOf, designWriteAnswerOf, workflowWriteAnswerOf } from './projection.js';
import type { WorkflowWrite } from './schema.js';
import type { workflowView } from './service.js';

const REVISIONS = 30;
const LIMIT = 30_000;

const document = (r: number) => ({
  id: 'w',
  flow: 'discharge',
  steps: Array.from({ length: 200 }, (_, n) => ({
    id: `s${n}`,
    title: `revision ${r} step ${n} ${'x'.repeat(150)}`,
  })),
  edges: Array.from({ length: 199 }, (_, n) => ({ from: `s${n}`, to: `s${n + 1}` })),
});

function bigDesign(): DesignView {
  return {
    workflowId: 'w',
    flow: 'discharge',
    status: 'proposed',
    revision: REVISIONS,
    proposedRevision: REVISIONS,
    approvedRevision: 1,
    approver: 'workflow-designs.approve',
    canDecide: true,
    waitingOn: { kind: 'none' },
    current: {
      revision: REVISIONS,
      updatedAt: '2026-10-04T00:00:00.000Z',
      document: document(REVISIONS),
    },
    revisions: Array.from({ length: REVISIONS }, (_, i) => ({
      revision: REVISIONS - i,
      designIssueId: null,
      document: document(REVISIONS - i),
      proposedBy: 'u',
      proposedByName: 'Lan',
      proposedAt: '2026-10-04T00:00:00.000Z',
      decision: null,
      decidedBy: null,
      decidedKind: null,
      decidedByName: null,
      decidedAt: null,
      reason: null,
      why: null,
      fromRevision: null,
      change: null,
      says: { reason: null },
      state: 'proposed',
      changes: [],
    })),
    builds: [],
  } as unknown as DesignView;
}

describe('a design write answers a summary', () => {
  it('stays under the bound with no revision document in it, the full view over it', () => {
    const design = bigDesign();
    const summary = JSON.stringify(designWriteAnswerOf(design, 'decide', 'summary'));
    expect(summary.length).toBeLessThan(LIMIT);
    expect(summary).not.toContain('"steps"');
    expect(JSON.parse(summary).act).toBe('decide');
    expect(JSON.stringify(designWriteAnswerOf(design, 'decide', 'full')).length).toBeGreaterThan(
      1_000_000,
    );
  });

  it('keeps the head and a count of each revision, so a person still reads what changed', () => {
    const answer = designWriteAnswerOf(bigDesign(), 'link_build', 'summary') as unknown as {
      status: string;
      revisions: { revision: number; stepCount: number }[];
    };
    expect(answer.status).toBe('proposed');
    expect(answer.revisions).toHaveLength(REVISIONS);
    expect(answer.revisions[0]).toMatchObject({ revision: REVISIONS, stepCount: 200 });
  });

  it('reads the same bound through the design read, summary by default of the MCP door', () => {
    expect(JSON.stringify(designReadOf(bigDesign(), 'summary', {})).length).toBeLessThan(LIMIT);
  });
});

// ISS-87 c4: a create or revise answers its act, the design's head and what it changed, never the document
describe('a workflow write answers act, head and what changed', () => {
  const write = (ids: string[]) =>
    ({
      flow: 'discharge',
      title: 'Discharge',
      steps: ids.map((id) => ({ id, title: `Step ${id}`, does: 'd', after: [] })),
    }) as unknown as WorkflowWrite;
  const shown = (doc: WorkflowWrite, revision: number) =>
    ({
      workflowId: 'w',
      revision,
      writer: 'u',
      writerName: 'Lan',
      design: { status: 'proposed', approvedRevision: 1 },
      document: { ...doc, id: 'w', createdAt: 't0', updatedAt: 't1' },
    }) as unknown as ReturnType<typeof workflowView>;

  it('names the steps a revise added and removed, and carries no step of the document', () => {
    const before = write(['a', 'b']);
    const after = write(['a', 'c']);
    const answer = workflowWriteAnswerOf(shown(after, 2), 'revise', { document: after, before });
    expect(answer.act).toBe('revise');
    expect(answer.head).toMatchObject({ workflowId: 'w', revision: 2, stepCount: 2 });
    expect(answer.changed?.steps).toEqual({ added: ['Step c'], removed: ['Step b'], changed: [] });
    expect(JSON.stringify(answer)).not.toContain('"steps":[');
  });

  it('reads every step of a create as added', () => {
    const doc = write(['a', 'b']);
    const answer = workflowWriteAnswerOf(shown(doc, 1), 'create', { document: doc });
    expect(answer.changed?.steps.added).toEqual(['Step a', 'Step b']);
  });

  it('answers changed null for a revise that wrote nothing', () => {
    const doc = write(['a']);
    const answer = workflowWriteAnswerOf(shown(doc, 3), 'revise', { document: doc, before: doc });
    expect(answer.changed).toBeNull();
  });
});
