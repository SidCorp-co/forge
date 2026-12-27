// @direct-test-of packages/core/drizzle/migrations/0837_the_issue_status_guides_teach_the_move_of_an_unheld_ops_delivery.sql
// ISS-2281: the issue-status guides draw the move of an ops delivery nobody holds.
import { describe, expect, it } from 'vitest';
import { seededTeaching } from '../knowledge/teaching-seed.fixture.js';

const flat = (slug: string) => (seededTeaching().get(slug)?.body ?? '').split(/\s+/).join(' ');

describe('the issue-status guides teach the move of an unheld ops delivery (ISS-2281)', () => {
  it('pipeline-and-issue-lifecycle: open to awaiting_release to closed, with no claim', () => {
    expect(flat('guide-pipeline-and-issue-lifecycle')).toContain(
      'goes from `open` to `awaiting_release` and then `closed` with no claim',
    );
  });
  it('the statuses page names the move on the rows it enters', () => {
    const p = flat('guide-pipeline-and-issue-lifecycle-statuses');
    expect(p).toContain('moves from `open` with no claim');
    expect(p).toContain('an unheld ops delivery, by a holder of `project.write`');
  });
});
