// @direct-test-of packages/core/drizzle/migrations/0768_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql
// @direct-test-of packages/core/src/schedules/cards.ts
// ISS-1870 (FB-1169, epod L-113): a watch proposed an issue for a failure fixed on 2026-12-10 because
// the rule it read (confirm twice) never said to read the fix history first.
import { describe, expect, it } from 'vitest';
import { guideAsRead, guideWithCards } from '../../tests/helpers/room-agent-guide.fixture.js';
import { SCHEDULE_REST_CARDS } from '../schedules/cards.js';

const flat = (s: string) => s.split(/\s+/).join(' ');
const guide = guideAsRead('script-schedules');
const prose = flat(guide ? guideWithCards(guide) : '');

describe('a watch reads the fix history before it proposes (ISS-1870)', () => {
  it('guide: one rule, for scripts and prompt runs', () => {
    expect(prose).toContain(
      "never files or proposes an issue for a failing check before it reads that check's latest firings and the closed or shipped issues that name it",
    );
    expect(prose).toContain(
      'if the failure stopped after a recorded fix, it says so and proposes nothing',
    );
  });
  it('the create card names the guide rule by slug', () => {
    expect(SCHEDULE_REST_CARDS['POST /api/schedules'].practice.join(' ')).toContain(
      'guide script-schedules, rule 3',
    );
  });
});
