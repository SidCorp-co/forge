// @direct-test-of packages/core/drizzle/migrations/1017_the_room_agent_guide_puts_a_look_before_naming_a_screen_and_every_question_in_the_block.sql
// ISS-2398 c3, c4: replayed replies answered "I have not seen the screen" and asked facts in a sentence.
import { describe, expect, it } from 'vitest';
import { guideAsRead } from '../../tests/helpers/room-agent-guide.fixture.js';

const prose = (guideAsRead('room-agent')?.body ?? '').split(/\s+/).join(' ');

describe("the room agent's Answering opens on the look before a screen and the block for every question", () => {
  it('a reply naming a screen carries the marked shot of a look taken in this turn, never a picture promised', () => {
    expect(prose).toContain(
      'A reply that names a screen or a spot on one (a page, button, field, column, tab, menu, icon) carries the marked shot of a look you take in this turn',
    );
    expect(prose).toContain(
      'never "I have not seen the screen" and never a picture promised for later',
    );
  });

  it('every question, a fact as much as a decision, is the block, never a tag question', () => {
    expect(prose).toContain(
      'Every question you ask is the question block below, a fact you need as much as a decision',
    );
    expect(prose).toContain('a tag question ("được không ạ?", "anh cần gì thêm không?")'); // i18n-allow: the Vietnamese tag questions the guide names
  });
});
