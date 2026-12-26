// @direct-test-of packages/core/drizzle/migrations/0818_the_issue_status_guides_say_a_run_closed_as_finished_keeps_its_issue_in_progress.sql
// ISS-2094 c20 (FB-1554): a run closed as finished keeps its issue in progress; one that died returns it.
import { describe, expect, it } from 'vitest';
import { seededTeaching } from '../knowledge/teaching-seed.fixture.js';

const flat = (slug: string) => (seededTeaching().get(slug)?.body ?? '').split(/\s+/).join(' ');

describe('the issue-status guides say both rules of a run end (ISS-2094 c20)', () => {
  it('pipeline-and-issue-lifecycle: finished stays in progress whatever it was taken from, died returns it', () => {
    const p = flat('guide-pipeline-and-issue-lifecycle');
    expect(p, 'the old rule: every end hands back').not.toContain('whatever its outcome');
    expect(p).toContain('The kernel makes it on its own when a run session dies or is ended idle.');
    expect(p).toContain('A run closed as finished (`forge-runner run close`, outcome `ended`)');
    expect(p).toContain(
      'the issue stays `in_progress` for its master to land, whatever status the run took it from, `draft` included',
    );
  });
  it('what-is-an-issue: only a run that dies hands back a draft', () => {
    const p = flat('guide-what-is-an-issue');
    expect(p).toContain('only a run that dies or is ended idle hands back a draft its holder took');
    expect(p).toContain('one closed as finished leaves it `in_progress`');
  });
});
