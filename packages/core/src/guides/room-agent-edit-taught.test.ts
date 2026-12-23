// @direct-test-of packages/core/drizzle/migrations/0768_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql
// @direct-test-of packages/core/src/support/edit-cards.ts
import { describe, expect, it } from 'vitest';
import { guideWithCards, ROOM_AGENT_GUIDE } from '../../tests/helpers/room-agent-guide.fixture.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { SUPPORT_EDIT_WINDOW_MINUTES } from '../support/edit-tool.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });

// ISS-1588 c2 (judge, served build 4219f0581d): the edit window was only in the bot's tool
// description; the served room-agent guide rendered 37 support.* cards and not support.edit.
describe('the served room-agent guide teaches the edit window', () => {
  it('lists support.edit among the doors it acts through', () => {
    expect(ROOM_AGENT_GUIDE.doors).toContain('support.edit');
  });
  it('carries the card sentence: own latest post, the window, never new facts, new facts a new post', () => {
    const served = guideWithCards(ROOM_AGENT_GUIDE).split(/\s+/).join(' ');
    expect(served).toContain(
      `An edit corrects only your own most recent post, within ${SUPPORT_EDIT_WINDOW_MINUTES} minutes of posting it, and never carries new facts`,
    );
    expect(served).toContain('anything new, such as the facts of a tell, is a new post');
  });
  // ISS-1534 c1 (judge, served build 8812ee10f): the guide said fifteen minutes, the card ten and
  // "never new facts"; one rule, said alike on both surfaces.
  it('says the same window and the same new-fact bar as the card, and no other window for an edit', () => {
    const served = guideWithCards(ROOM_AGENT_GUIDE).split(/\s+/).join(' ');
    const words: Record<number, string> = { 10: 'ten' };
    expect(served).toContain(
      `lands within ${words[SUPPORT_EDIT_WINDOW_MINUTES]} minutes of your last post (the edit window) with the person silent is an edit of that post (support.edit) where it corrects or completes it, never where it carries a new fact`,
    );
    expect(served).not.toMatch(/inside those fifteen minutes[^.]*edit/);
  });
});
