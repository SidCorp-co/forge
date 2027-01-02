// ISS-2425 c1 (from ISS-2093 c2): masters' reports called a push or a merge released. Core refuses the
// wordings its check lists (`support/released-claim.ts`); the master's release page teaches the rest:
// say what landed and what still waits for its release, and say production has the work only where the
// build production serves holds it.
// @direct-test-of packages/core/drizzle/migrations/1008_the_master_release_page_teaches_saying_what_landed_and_what_waits_for_its_release.sql

import { describe, expect, it } from 'vitest';
import { seededTeaching } from '../knowledge/teaching-seed.fixture.js';

const PAGE = 'guide-forge-master-releases';
const flat = (text: string) => text.split(/\s+/).join(' ');
const pageThrough = (migration?: string) => flat(seededTeaching(migration).get(PAGE)?.body ?? '');

const TAUGHT = [
  'A report says what landed and what still waits for its release.',
  'A push or a merge is a landing',
  'waits for its release',
  'says released only with the version whose record reads shipped',
  'only where the build production serves holds it',
  'never production by that alone',
  'list what landed apart from what is live',
];

describe('the master release page teaches what landed and what waits for its release (ISS-2425 c1)', () => {
  it('teaches each clause once it is seeded', () => {
    const page = pageThrough();
    for (const clause of TAUGHT) expect(page, clause).toContain(clause);
    expect(page.split(TAUGHT[0] as string)).toHaveLength(2);
  });

  it('is absent from the page as seeded before it, so the check reads the new text', () => {
    const before = pageThrough(
      '1007_the_release_tags_guide_teaches_the_backfill_of_a_release_shipped_before_its_host_was_bound',
    );
    expect(before).toContain('A store or deploy state is said from a live read');
    expect(before).not.toContain(TAUGHT[0]);
  });
});
