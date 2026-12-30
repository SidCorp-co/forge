import type { RequirementDetail } from '@forge/contracts/requirements';
import { describe, expect, it } from 'vitest';
import { requirementLinkAnswerOf, requirementWriteAnswerOf } from './projection.js';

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

describe('a requirement write answers its act, the head and what changed (ISS-87 c4)', () => {
  const written = {
    ...detail,
    latestRevision: { revision: 41, state: 'draft' },
    revisions: [
      {
        revision: 41,
        state: 'draft',
        baseRevision: 40,
        spec: big,
        criteria: [],
        criteriaChanges: { against: 40, added: ['BC-60'], changed: ['BC-2'], removed: ['BC-3'] },
        specChanges: {
          against: 40,
          title: { before: 'T', after: 'T2' },
          goal: null,
          kind: null,
          personas: null,
          scopeIn: null,
          scopeOut: null,
          criteria: [],
        },
      },
      ...(detail.revisions as unknown[]),
    ],
  } as unknown as RequirementDetail;

  it('names the revision a revise wrote, against its base, criteria and spec field by field', () => {
    const text = JSON.stringify(
      requirementWriteAnswerOf(written, 'revise', { revision: 41 }, false),
    );
    expect(text.length).toBeLessThan(LIMIT);
    expect(JSON.parse(text)).toEqual({
      act: 'revise',
      requirement: expect.objectContaining({
        key: 'REQ-1',
        latestRevision: { revision: 41, state: 'draft' },
      }),
      changed: {
        revision: 41,
        state: 'draft',
        against: 40,
        criteria: { added: ['BC-60'], changed: ['BC-2'], removed: ['BC-3'] },
        spec: { title: { before: 'T', after: 'T2' } },
      },
    });
  });

  it('says a create created it, and names every criterion of its first revision as added', () => {
    const first = {
      ...detail,
      revisions: [
        {
          revision: 1,
          state: 'draft',
          baseRevision: null,
          criteria: [{ code: 'BC-1' }, { code: 'BC-2' }],
          criteriaChanges: null,
          specChanges: {
            against: null,
            title: null,
            goal: null,
            kind: null,
            personas: null,
            scopeIn: null,
            scopeOut: null,
            criteria: [],
          },
        },
      ],
    } as unknown as RequirementDetail;
    expect(requirementWriteAnswerOf(first, 'create', { revision: 1 }, true)).toMatchObject({
      act: 'create',
      created: true,
      changed: { revision: 1, against: null, criteria: { added: ['BC-1', 'BC-2'], removed: [] } },
    });
  });

  it('names the design a link touched and whether it is linked now', () => {
    expect(
      requirementWriteAnswerOf(detail, 'unlink_design', { workflowId: 'x', flow: 'gone' }, false),
    ).toMatchObject({
      act: 'unlink_design',
      changed: { workflow: 'gone', linked: false },
    });
  });
});
