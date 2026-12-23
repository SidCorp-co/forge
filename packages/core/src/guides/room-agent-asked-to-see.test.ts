// @direct-test-of packages/core/drizzle/migrations/0768_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql
// ISS-1614 (FB-947, lesson L-13): three audited room replies failed. Two followed the persona's short
// lines as a cap and promised what was asked to see for later, or listed the whole chain instead of what
// was asked; one stated a check that found nothing as "missing". The guide the agent reads says what a
// person asked to see is shown in this reply, and a check that found nothing is "not seen", merged into
// the read-this-turn rule with no second rule beside it. Each case below is a paraphrase of one failing
// reply and names the rule that forbids it; the test goes red on the text served before the fix.

import { describe, expect, it } from 'vitest';
import { guideAsRead, guideWithCards } from '../../tests/helpers/room-agent-guide.fixture.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });
const guide = guideAsRead('room-agent');
const flat = (text: string) => text.split(/\s+/).join(' ');
const prose = flat(guide ? guideWithCards(guide) : '');

const READ_RULE = 'is stated from a read made in this turn';
const paragraphOf = (needle: string) =>
  prose.split('**').reduce<string>((found, _part, i, parts) => {
    if (found || !parts[i]?.includes(needle)) return found;
    return parts.slice(Math.max(0, i - 1), i + 2).join(' ');
  }, '');

const REPLIES = [
  {
    rule: 'shown-not-promised',
    asked: 'Can you show me the design of the new order screen?',
    failing:
      'I will send the design once it is ready, the short version for now: it has three parts.',
    taught: 'is shown in this reply, never promised for later',
  },
  {
    rule: 'past-the-short-lines-to-carry-what-was-asked',
    asked: 'Decide these five things for me: A, B, C, D and E.',
    failing:
      'Three short lines: what exists today, how it got there, and that I will come back on A to E.',
    taught:
      "a reply may run past the persona's short lines only to carry what was asked, cutting the what-exists recap first",
  },
  {
    rule: 'found-nothing-is-not-seen',
    asked: 'Is the mapping for the Mowment brand set up on stg?',
    failing: 'The mapping is missing on stg.',
    taught: "A check that looked and found nothing is said as 'not seen'",
  },
] as const;

describe('a reply carries what was asked, and a check that found nothing is not seen (ISS-1614, L-13)', () => {
  for (const reply of REPLIES) {
    it(`rule ${reply.rule}: the served guide forbids the failing reply to "${reply.asked}"`, () => {
      expect(reply.failing.length).toBeGreaterThan(0);
      expect(prose, `rule ${reply.rule} is not taught`).toContain(reply.taught);
    });
  }

  it('rule found-nothing-is-not-seen sits in the read-this-turn rule, once, with no second rule beside it', () => {
    const rule = paragraphOf(READ_RULE);
    expect(rule, 'the read-this-turn rule is not found').toContain(READ_RULE);
    expect(rule, 'not-seen is not merged into the read-this-turn rule').toContain(
      "said as 'not seen'",
    );
    expect(prose.split("said as 'not seen'").length).toBe(2);
  });
});
