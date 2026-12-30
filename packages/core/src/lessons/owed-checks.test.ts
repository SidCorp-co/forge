// ISS-2096 E7 (c22 to c24): a finding is the judging step working; a step's own errors count, once each.
// @direct-test-of packages/core/src/lessons/owed-checks.ts

import { randomUUID } from 'node:crypto';
import type { CorrectionSource } from '@forge/contracts/lessons';
import { describe, expect, it } from 'vitest';
import { type OwedRow, owedOf } from './owed-checks.js';

const approvedAt = new Date('2026-12-01T00:00:00Z');
const before = new Date('2026-11-20T00:00:00Z');
const after = new Date('2026-12-20T00:00:00Z');

const row = (
  source: CorrectionSource,
  reason: string,
  saidAt = before,
  stepReadAt: Date | null = null,
): OwedRow => ({
  correctionId: randomUUID(),
  stepReadAt,
  id: 'lesson-1',
  number: 63,
  sentence: 'Before concluding a root cause, separate observed evidence from inference.',
  approvedAt,
  about: 'process',
  scopeItemKind: null,
  source,
  reason,
  saidAt,
});

describe('a lesson owes a Forge step item only for a step that erred', () => {
  it('owes nothing for judges failing an implementation, and counts each as a finding (c22, forge L-201)', () => {
    const { owed, findings } = owedOf([
      row('verdict_failed', 'Padding is 41px where the mockup says 20px.'),
      row('verdict_failed', 'The title is empty on 35 tiles.'),
      row('verdict_failed', 'At 400px the action bar hides under the bottom menu.', after),
    ]);
    expect(owed).toEqual([]);
    expect(findings).toBe(3);
  });

  it('still owes one for three distinct errors of the step itself (c23)', () => {
    const { owed } = owedOf([
      row('self_audit', 'The brief was left wider than FB-77 agreed.'),
      row('room', 'The reply named a table, not the site.'),
      row('suggestion_rejected', 'The criterion was written wider than the behaviour.'),
      row('verdict_failed', 'The scan screen cannot be opened on a phone.'),
    ]);
    expect(owed).toHaveLength(1);
    expect(owed[0]?.reasons).toHaveLength(3);
    expect(owed[0]?.reasons.join(' ')).not.toContain('scan screen');
  });

  it('owes nothing for app reports beside one decline (c24, FB-1435 adminhub-api L-63)', () => {
    const { owed } = owedOf([
      row('feedback_triaged', 'The order worker restarted 8 times in 92 minutes.'),
      row('feedback_triaged', "Designs are missing from a lead's My Task list."),
      row('feedback_declined', 'A site address without https is correct by design.'),
    ]);
    expect(owed).toEqual([]);
  });

  it('counts one event said three times in the same words once (c24, FB-1284)', () => {
    const wait = 'The release waited eight days  for its judge.';
    const { owed } = owedOf([
      row('self_audit', wait),
      row('self_audit', wait.toUpperCase()),
      row('self_audit', ` ${wait} `),
    ]);
    expect(owed).toEqual([]);
  });

  it('owes nothing for two self-corrections beside an app report (boundary, FB-1310)', () => {
    const { owed } = owedOf([
      row('self_audit', 'The brief was left wider than FB-77 agreed.'),
      row('self_audit', 'A criterion was written wider than existing behaviour.'),
      row('feedback_triaged', 'A design is stuck at Assigned.'),
    ]);
    expect(owed).toEqual([]);
  });

  it('owes one for a single step error repeated after approval, never for a finding repeated (boundary)', () => {
    expect(owedOf([row('verdict_failed', 'Still 41px.', after)]).owed).toEqual([]);
    const { owed } = owedOf([row('room', 'The reply named a table again.', after)]);
    expect(owed).toMatchObject([{ repeats: 1, number: 63 }]);
  });

  it('owes no second reading once the steward read it, until a newer correction joins it (c31)', () => {
    const read = new Date('2026-12-21T00:00:00Z');
    const three = (at: Date) => [
      row('self_audit', 'The gate ran last (1).', before, at),
      row('self_audit', 'The gate ran last (2).', before, at),
      row('self_audit', 'The gate ran last (3).', after, at),
    ];
    expect(owedOf(three(read)).owed).toEqual([]);
    const newer = [
      ...three(read),
      row('room', 'The gate ran last again.', new Date('2026-12-22'), read),
    ];
    expect(owedOf(newer).owed).toMatchObject([{ number: 63, repeats: 2 }]);
    expect(owedOf(newer).owed[0]?.corrections.map((c) => c.repeat)).toEqual([
      false,
      false,
      true,
      true,
    ]);
  });
});
