// @direct-test-of packages/core/src/suggestions/decide-gate.ts
// ISS-2095 c29 (FB-1694, REQ-122 BC-56): outside strict the project's master decides a suggested change
// to a requirement revision (revision_diff) by the right that lets it accept that revision, so a builder's
// suggestion never waits on an approver the project does not have. Under strict, or from a run's seat,
// it is refused by name, saying who holds it.

import type { CallerSeat } from '../credentials/pat-scope.js';
import { describe, expect, it } from 'vitest';
import { suggestionDecideRefusal } from './decide-gate.js';

const P = '22222222-2222-4222-8222-222222222222';
const master = { projectId: P, role: 'member' as const, grants: [] };
const admin = { projectId: P, role: 'admin' as const, grants: [] };
const seat = (kind: CallerSeat['kind'], what: string): CallerSeat => ({ kind, projectId: P, what });
const MASTER = seat('master', "the project's placed master");
const RUN = seat('other', 'run 1e3f3e15 of the master');

describe('who decides a revision_diff suggestion (ISS-2095 c29)', () => {
  it("lets the project's master accept or reject one outside strict", () => {
    expect(
      suggestionDecideRefusal(master, 'revision_diff', {
        agency: 'agent',
        profile: 'standard',
        seat: MASTER,
      }),
    ).toBeNull();
  });

  it('refuses the master under strict, saying the project is strict', () => {
    const r = suggestionDecideRefusal(master, 'revision_diff', {
      agency: 'agent',
      profile: 'strict',
      seat: MASTER,
    });
    expect(r?.permission).toBe('suggestions.approve');
    expect(r?.detail).toContain('strict');
  });

  it("refuses a run's call outside strict, pointing it back at its master", () => {
    const r = suggestionDecideRefusal(master, 'revision_diff', {
      agency: 'agent',
      profile: 'standard',
      seat: RUN,
    });
    expect(r?.permission).toBe('suggestions.approve');
    expect(r?.detail).toContain('master that dispatched it');
  });

  it('keeps every other kind to a holder of suggestions.approve, the master included', () => {
    const ask = { agency: 'agent' as const, profile: 'standard' as const, seat: MASTER };
    expect(suggestionDecideRefusal(master, 'requirement_draft', ask)?.permission).toBe(
      'suggestions.approve',
    );
    expect(suggestionDecideRefusal(admin, 'requirement_draft', ask)).toBeNull();
  });
});
