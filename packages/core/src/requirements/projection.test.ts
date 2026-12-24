import type { RequirementDetail } from '@forge/contracts/requirements';
import { describe, expect, it } from 'vitest';
import { requirementLinkAnswerOf } from './projection.js';

// ISS-87: a link answered the whole requirement (36k characters for REQ-1). Planted: a requirement
// with 40 revisions of 5k each and 60 criteria bodies answers a link under LIMIT characters.

const LIMIT = 12_000;
const big = 'b'.repeat(5_000);

const detail = {
  id: 'r',
  key: 'REQ-1',
  title: 'T',
  area: null,
  shortName: null,
  status: 'agreed',
  currentRevision: 40,
  latestRevision: { revision: 40, state: 'agreed' },
  updatedAt: '2026-10-04T00:00:00.000Z',
  standing: {
    state: 'agreed',
    facts: { criteria: 60 },
    waitingOn: { kind: 'none' },
    coverage: Array.from({ length: 60 }, (_, n) => ({ code: `BC-${n}`, body: big })),
  },
  revisions: Array.from({ length: 40 }, (_, n) => ({ revision: n + 1, spec: big })),
  criteria: Array.from({ length: 60 }, (_, n) => ({ code: `BC-${n}`, body: big })),
  issues: [
    { displayId: 'ISS-9', title: 'Build it', status: 'open', plannedRevision: 40, shippedIn: null },
  ],
  workflows: [
    { workflowId: 'w', flow: 'f', title: 'F', designStatus: 'approved', approvedRevision: 2 },
  ],
  contracts: [],
} as unknown as RequirementDetail;

describe('a requirement link answers what it changed', () => {
  it('stays under the bound and names the act and the linked issues', () => {
    expect(JSON.stringify(detail).length).toBeGreaterThan(500_000);
    const text = JSON.stringify(requirementLinkAnswerOf(detail, 'link_issue'));
    expect(text.length).toBeLessThan(LIMIT);
    expect(text).not.toContain(big.slice(0, 50));
    expect(JSON.parse(text)).toMatchObject({
      act: 'link_issue',
      key: 'REQ-1',
      issues: [{ key: 'ISS-9', status: 'open' }],
    });
  });
});
