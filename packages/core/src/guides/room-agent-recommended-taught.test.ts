// @direct-test-of packages/core/drizzle/migrations/0768_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql
// @direct-test-of packages/core/drizzle/migrations/0797_the_go_ahead_and_the_form_of_address_open_the_room_agent_guide.sql
// @direct-test-of packages/core/drizzle/migrations/1007_the_room_agent_asks_the_person_an_agreed_option_hands_the_work_to.sql
// ISS-1799: an owner's "go with your recommendation" or "just handle it" agrees every option the room agent marked
// recommended in the thread, sub-steps included; it asks first only before deleting data, locking or
// disabling a real person's account, or a production deploy with no approved release.

import { describe, expect, it } from 'vitest';
import { guideAsRead, guideWithCards } from '../../tests/helpers/room-agent-guide.fixture.js';
import { seededTeaching } from '../knowledge/teaching-seed.fixture.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });
const guide = guideAsRead('room-agent');
const GO =
  'answers with a go-ahead in a thread, in any language ("as you recommend", "handle it now", "theo đề xuất", "xử lý luôn")'; // i18n-allow: quoted owner go-aheads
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

describe('the go-ahead rule is on the first page of the guide, not one page deep (ISS-1799 c1)', () => {
  const first = (seededTeaching().get('guide-room-agent')?.body ?? '').split(/\s+/).join(' ');
  it('holds the rule, the Vietnamese go-aheads and the three asks that stay', () => {
    expect(first).toContain(GO);
    expect(first).toContain('"theo đề xuất", "xử lý luôn"'); // i18n-allow: quoted owner go-aheads
    expect(first).toContain('do them all, then report what was done');
    expect(first).toContain('only before deleting data');
    expect(first).toContain('hands the work to another person, ask that person yourself, in a');
    expect(first).toContain('say in the case who you asked, where and when'); // ISS-2283 c141
  });
  it('names the one form of address, so a mark is never added to a name (ISS-1741 c2)', () => {
    expect(first).toContain('`from.callThem`');
    expect(first).toContain('never add or change one');
  });
  it('leaves the consent page a pointer, not a second copy of the rule', () => {
    const consent = seededTeaching().get('guide-room-agent-consent-and-handover')?.body ?? '';
    expect(consent).not.toContain('his agreement to every option you marked');
  });
});
