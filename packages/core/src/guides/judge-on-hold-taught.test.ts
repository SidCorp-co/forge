// @direct-test-of packages/core/drizzle/migrations/1018_a_judge_is_declared_over_an_issue_on_hold_without_leaving_the_park.sql
// A judge over an issue on hold was refused ISSUE_AT_REST and the dispatch guide said so (ISS-2284 c134).
import { describe, expect, it } from 'vitest';
import { restingRefusal } from '../issues/issue-resting.js';
import { seededTeaching } from '../knowledge/teaching-seed.fixture.js';

const flat = (s: string) => s.split(/\s+/).join(' ');

describe('a judge is declared over an issue on hold (ISS-2284 c134)', () => {
  it('the dispatch guide refuses only a builder over it, and says the judge leaves it parked', () => {
    const dispatch = flat(seededTeaching().get('guide-dispatch')?.body ?? '');
    expect(dispatch).toContain(
      '`needs_info`, or an `on_hold`, `closed` or `dropped` one in a run not `qa` or `reviewer`',
    );
    expect(dispatch).toContain('`--role reviewer`, leaving it parked');
  });

  it('the refusal a builder meets names the judge route', () => {
    const refused = restingRefusal(
      [{ issueKey: 'ISS-7', status: 'on_hold' }],
      'the take',
      'runner',
    );
    expect(refused?.refusals[0]?.detail).toContain('--role qa');
  });
});
