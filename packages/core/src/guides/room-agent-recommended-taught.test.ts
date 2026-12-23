// @direct-test-of packages/core/drizzle/migrations/0767_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql
// ISS-1799: an owner's "go with your recommendation" or "just handle it" agrees every option the room agent marked
// recommended in the thread, sub-steps included; it asks first only before deleting data, locking or
// disabling a real person's account, or a production deploy with no approved release.

import { describe, expect, it } from 'vitest';
import { guideAsRead, guideWithCards } from '../../tests/helpers/room-agent-guide.fixture.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });
const guide = guideAsRead('room-agent');
const GO =
  'answers with a go-ahead in a thread, in any language ("as you recommend", "handle it now")';
const prose = (guide ? guideWithCards(guide) : '').split(/\s+/).join(' ');

describe('the room agent acts on what it recommended (ISS-1799)', () => {
  it('teaches that an owner go-ahead agrees every recommended option, sub-steps included, then a report', () => {
    expect(prose).toContain(GO);
    expect(prose).toContain('every option you marked as recommended in that thread, the sub-steps');
    expect(prose).toContain('do them all, then report what was done');
  });

  it('names exactly the three asks that stay, and sends missing access to the orchestrator', () => {
    expect(prose).toContain(
      "only before deleting data, locking or disabling a real person's account, or a production deploy with no approved release",
    );
    expect(prose).toContain('hand it to the orchestrator and say so, never back to the owner');
  });
});
