// ISS-79: a requirement waits on a signer to triage the feedback about it, and its facts carry the counts.
// @direct-test-of packages/core/src/requirements/standing.ts
import { describe, expect, it } from 'vitest';
import { deriveStanding } from './standing.js';

const at = (iso: string) => new Date(iso);

const input = (
  status: 'agreed' | 'accepted',
  feedback: { open: number; untriaged: readonly string[] },
) => ({
  status,
  owner: { id: 'u1', name: 'Ba', kind: 'human' as const },
  viewer: null,
  revisions: [
    {
      revision: 1,
      state: 'current' as const,
      authorId: 'u1',
      authorName: 'Ba',
      authorKind: 'human' as const,
      authorAgency: 'human' as const,
      createdAt: at('2026-09-25T00:00:00Z'),
      proposedAt: at('2026-09-25T01:00:00Z'),
      decidedAt: at('2026-09-26T00:00:00Z'),
    },
  ],
  currentRevision: 1,
  criteria: [],
  issues: [],
  issueCriteria: [],
  openSuggestionKinds: [],
  stalePins: [],
  staleContractPins: [],
  unapprovedDesigns: [] as { flow: string; title: string; designStatus: string | null }[],
  feedback,
  judge: 'self' as 'self' | 'independent' | null,
  agreedAt: at('2026-09-01T00:00:00Z'),
  release: null,
  updatedAt: at('2026-09-26T00:00:00Z'),
  statusSince: at('2026-09-26T00:00:00Z'),
  master: 'serves' as const,
  now: at('2026-09-28T00:00:00Z'),
});

describe('untriaged feedback about a requirement', () => {
  it('one item is named in the act, the rule lists it, and the facts count it', () => {
    const s = deriveStanding(input('agreed', { open: 1, untriaged: ['FB-5'] }));
    expect(s.waitingOn.act).toBe('triage FB-5');
    expect(s.waitingOn.rule).toContain('FB-5');
    expect(s.facts).toMatchObject({ feedbackOpen: 1, feedbackUntriaged: 1 });
  });

  it('several items are counted in the act', () => {
    const s = deriveStanding(input('agreed', { open: 3, untriaged: ['FB-2', 'FB-3'] }));
    expect(s.waitingOn.act).toBe('triage 2 feedback items');
    expect(s.facts).toMatchObject({ feedbackOpen: 3, feedbackUntriaged: 2 });
  });

  it('an accepted requirement still waits on it', () => {
    const s = deriveStanding(input('accepted', { open: 1, untriaged: ['FB-7'] }));
    expect(s.waitingOn.act).toBe('triage FB-7');
  });

  it('open but already triaged feedback asks nothing and is still counted', () => {
    const s = deriveStanding(input('accepted', { open: 2, untriaged: [] }));
    expect(s.waitingOn.act).not.toContain('triage');
    expect(s.facts).toMatchObject({ feedbackOpen: 2, feedbackUntriaged: 0 });
  });
});
