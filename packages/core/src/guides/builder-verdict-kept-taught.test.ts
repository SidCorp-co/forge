// @direct-test-of packages/core/drizzle/migrations/1010_the_proving_guide_says_a_builders_own_verdict_is_kept_and_marked_never_refused.sql
// ISS-2415 (owner 2027-01-01: record agents' acts, never limit them): what the proving guide says of a builder's own verdict.
import { describe, expect, it } from 'vitest';
import { guideAsRead } from '../../tests/helpers/room-agent-guide.fixture.js';

const prove = (guideAsRead('issue-flow')?.body ?? '').split(/\s+/).join(' ');

describe("the proving guide on a builder's own pass or short", () => {
  it('no longer says it is refused and nothing is written', () => {
    expect(prove).not.toContain('is refused by name, `VERDICT_BY_BUILDER`, and nothing is written');
  });

  it('says it is kept, marked the builder’s own, and counts only where the gate allows', () => {
    expect(prove).toContain(
      "Its own `pass` or `short` is kept and marked the builder's own (`byBuilder`), never refused; where the gate profile enforces gate `builder_verdict` it never counts (`VERDICT_BY_BUILDER`).",
    );
  });
});
