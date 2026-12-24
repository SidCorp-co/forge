// @direct-test-of packages/core/src/issues/short-closed-restore-decide.ts

import { describe, expect, it } from 'vitest';
import { decideRestore, type RestoreFacts } from './short-closed-restore-decide.js';

/** A merged issue the boot reconcile reopened, with one run-evidence notice and one `skipped` verdict since: neither is a fact here. */
const base: RestoreFacts = {
  merged: true,
  standingFails: 0,
  heldShorts: 0,
  laterReopenBy: [],
  reopenRequests: 0,
  passesAfterReopen: 0,
};

describe('decideRestore (ISS-2144: select by evidence, not silence)', () => {
  it('restores a merged reconcile-reopen that only collected system notices and a skipped verdict', () => {
    expect(decideRestore(base)).toEqual({ kind: 'restore' });
  });

  it('keeps a standing fail at reopen, naming it', () => {
    expect(decideRestore({ ...base, standingFails: 1 })).toEqual({
      kind: 'stay',
      reason: 'a newest fail stands',
    });
  });

  it('keeps a short at a held commit at reopen, naming it', () => {
    expect(decideRestore({ ...base, heldShorts: 1 })).toEqual({
      kind: 'stay',
      reason: 'a short stands at a held commit',
    });
  });

  it('keeps an issue a person or agent reopened again, naming who', () => {
    const d = decideRestore({ ...base, laterReopenBy: ['human'] });
    expect(d).toEqual({ kind: 'stay', reason: 'reopened again after the reconcile by human' });
  });

  it('keeps an issue a comment asked to reopen', () => {
    expect(decideRestore({ ...base, reopenRequests: 1 }).kind).toBe('stay');
  });

  it('keeps an issue judged pass after the reopen', () => {
    expect(decideRestore({ ...base, passesAfterReopen: 1 }).kind).toBe('stay');
  });

  it('drops an unmerged issue with its reason', () => {
    expect(decideRestore({ ...base, merged: false }).kind).toBe('drop');
  });
});
