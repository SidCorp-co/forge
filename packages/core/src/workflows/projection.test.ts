import { describe, expect, it } from 'vitest';
import type { DesignView } from './design-service.js';
import { designReadOf, designWriteAnswerOf } from './projection.js';

// ISS-87: a design write answered the document of every revision (30k-170k characters). The bound is
// planted: a design of REVISIONS revisions, each a 200-step document, answers a write under LIMIT
// characters, and the same design read in full is far over it, so the test goes red if the summary
// ever carries a document again.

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
