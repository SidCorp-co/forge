// @direct-test-of packages/core/drizzle/migrations/0824_the_issue_status_guides_say_a_mistaken_drop_is_undone_within_seven_days.sql
// ISS-2314: the issue-status guides say a mistaken drop is undone, never filed again.
import { describe, expect, it } from 'vitest';
import { seededTeaching } from '../knowledge/teaching-seed.fixture.js';

const flat = (slug: string) => (seededTeaching().get(slug)?.body ?? '').split(/\s+/).join(' ');

describe('the issue-status guides say a drop made by mistake is undone (ISS-2314)', () => {
  it('pipeline-and-issue-lifecycle: the undo, its window and its refusals', () => {
    const p = flat('guide-pipeline-and-issue-lifecycle');
    expect(p, 'the old rule: no way back').not.toContain('`dropped` has no exit');
    expect(p, 'the old rule: file it again').not.toContain('re-filing is the correct move');
    expect(p).toContain("Within 7 days of the issue's latest drop");
    expect(p).toContain('`{ "act": "drop", "reason": <why> }`');
    expect(p).toContain('`on_hold` for review');
    for (const code of ['TRANSITION_REASON_REQUIRED', 'UNDO_WINDOW_EXPIRED', 'UNDO_EDGE_CYCLE']) {
      expect(p).toContain(code);
    }
  });
  it('the statuses page names the one way out of dropped', () => {
    const p = flat('guide-pipeline-and-issue-lifecycle-statuses');
    expect(p).toContain('The one way out of `dropped` is the undo of the drop');
    expect(p).toContain('UNDO_WINDOW_EXPIRED');
  });
  it('what-is-an-issue: a mistaken drop is never filed again', () => {
    expect(flat('guide-what-is-an-issue')).toContain('undone within 7 days');
    expect(flat('guide-what-is-an-issue')).toContain('never filed again');
  });
});
