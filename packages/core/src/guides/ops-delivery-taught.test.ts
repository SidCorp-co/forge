// @direct-test-of packages/core/drizzle/migrations/0922_the_guides_teach_that_only_a_release_moves_an_issue_to_awaiting_release.sql
// ISS-2281, ISS-2324: the issue-status guides draw the release of an ops delivery nobody holds.
import { describe, expect, it } from 'vitest';
import { seededTeaching } from '../knowledge/teaching-seed.fixture.js';

const flat = (slug: string) => (seededTeaching().get(slug)?.body ?? '').split(/\s+/).join(' ');

describe('the issue-status guides teach the move of an unheld ops delivery (ISS-2281)', () => {
  it('pipeline-and-issue-lifecycle: released from open with no claim', () => {
    expect(flat('guide-pipeline-and-issue-lifecycle')).toContain(
      'is released from `open` with no claim',
    );
  });
  it('the statuses page names the move on the rows it enters', () => {
    const p = flat('guide-pipeline-and-issue-lifecycle-statuses');
    expect(p).toContain('moves from `open`)');
    expect(p).toContain('AWAITING_RELEASE_BY_RELEASE_ONLY');
    expect(p).toContain('an unheld ops delivery, by a holder of `project.write`');
  });
});
