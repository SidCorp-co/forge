// @direct-test-of packages/core/drizzle/migrations/0861_a_cleanup_runs_landings_are_released_by_a_cut_naming_the_run.sql
// ISS-2334 (REQ-158): the cleanup-audit and dispatch guides teach how a cleanup run's landings reach
// production with no issue waiting: a cut naming the run, with the words a user reads, and no carrier issue.
import { TEACHING_TEXT_MAX_BYTES } from '@forge/contracts/teaching';
import { describe, expect, it } from 'vitest';
import { seededTeaching } from '../knowledge/teaching-seed.fixture.js';

const body = (slug: string) => seededTeaching().get(slug)?.body ?? '';
const flat = (slug: string) => body(slug).split(/\s+/).join(' ');
const CALL = '`{ issueIds: [], cleanupRun: <';

describe("the guides teach the release of a cleanup run's landings (ISS-2334)", () => {
  it('cleanup-audit: what the run lands is released by a cut naming it, never by a carrier issue', () => {
    const g = flat('guide-cleanup-audit');
    expect(g).toContain('POST /api/projects/:id/release-batches');
    expect(g).toContain(CALL);
    expect(g).toContain('`name` and `summary`');
    expect(g).toContain('same release checks and production approval');
    expect(g).toContain('Never file or move an issue only to carry them');
  });

  it('dispatch: the master cuts it once the report is in and nothing waits, inside the byte budget', () => {
    const g = flat('guide-dispatch');
    expect(g).toContain("A cleanup run's landings wait for no issue");
    expect(g).toContain(CALL);
    expect(g).toContain('File no carrier issue');
    expect(new TextEncoder().encode(body('guide-dispatch')).length).toBeLessThanOrEqual(
      TEACHING_TEXT_MAX_BYTES,
    );
  });
});
