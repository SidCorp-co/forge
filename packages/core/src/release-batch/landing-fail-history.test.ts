import { describe, expect, it } from 'vitest';
import { failStandingAt, olderFailShas } from './landing-fail-history.js';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const D = 'd'.repeat(40);
const v = (verdict: string, sha: string | null, createdAt = '2026-10-27T10:00:00Z') => ({
  verdict,
  identityKind: sha ? 'commit' : null,
  commitSha: sha,
  createdAt,
});

describe('a fail a later verdict superseded still stands against what shipped (REQ-45 BC-14)', () => {
  // history is newest first: pass at D (later, not held) over a fail at the recorded commit B
  const history = [v('pass', D), v('fail', B)];

  it('names the older fail at the recorded commit', () => {
    const shas = olderFailShas(history, null, null);
    expect(shas).toEqual([B]);
    expect(failStandingAt(shas, B, () => undefined)).toBe(B);
  });

  it('names an older fail at an earlier commit only where the recorded commit holds it', () => {
    const shas = olderFailShas([v('pass', D), v('fail', A)], null, null);
    expect(failStandingAt(shas, B, (s) => (s === A ? true : undefined))).toBe(A);
    expect(failStandingAt(shas, B, () => false)).toBeNull();
    expect(failStandingAt(shas, B, () => undefined)).toBeNull();
  });

  it('reads no fail where the newest verdict is the only one, or the older one is a pass', () => {
    expect(olderFailShas([v('fail', B)], null, null)).toEqual([]);
    expect(olderFailShas([v('pass', D), v('pass', B)], null, null)).toEqual([]);
  });

  it("skips a fail recorded at or before the issue's last reopen", () => {
    const reopened = new Date('2026-10-27T10:00:00Z');
    expect(olderFailShas(history, reopened, null)).toEqual([]);
  });
});
