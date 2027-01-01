// @direct-test-of packages/core/drizzle/migrations/0768_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql
// @direct-test-of packages/core/drizzle/migrations/0797_the_go_ahead_and_the_form_of_address_open_the_room_agent_guide.sql
// @direct-test-of packages/core/drizzle/migrations/0999_a_confirmers_own_instruction_is_the_agreement_and_a_complaint_of_asking_twice_sets_no_careful_mode.sql
// ISS-1799: an owner's "go with your recommendation" or "just handle it" agrees every option the room agent marked
// recommended in the thread, sub-steps included; it asks first only before deleting data, locking or
// disabling a real person's account, or a production deploy with no approved release.

import { describe, expect, it } from 'vitest';
import { guideAsRead, guideWithCards } from '../../tests/helpers/room-agent-guide.fixture.js';
import { seededTeaching } from '../knowledge/teaching-seed.fixture.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { ROOM_INCIDENT_REST_CARDS } from '../support/room-incident-cards.js';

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

// ISS-2288 c102: #sid-catalog 12-25, a confirmer's instruction was asked again, and the complaint of the double
// confirmation put the thread in careful mode: the consent page said agreement, never that the instruction is it
describe('an instruction from a person who may agree is the agreement (ISS-2288 c102)', () => {
  const consent = (seededTeaching().get('guide-room-agent-consent-and-handover')?.body ?? '')
    .split(/\s+/)
    .join(' ');
  it('the consent page says so, and a complaint of asking twice sets no careful mode', () => {
    expect(consent).toContain("that member's own instruction to do it is that agreement");
    expect(consent).toContain('never ask them to confirm what the instruction already said');
    expect(consent).toContain('A complaint that you asked twice puts no thread in careful mode');
  });
  it('the complaint card sends a complaint of over-asking to the act, never to careful mode', () => {
    const card = JSON.stringify(
      ROOM_INCIDENT_REST_CARDS['POST /api/projects/:id/support/room-incidents'],
    );
    expect(card).toContain(
      'a person complains that you asked to confirm what their instruction already said',
    );
    expect(card).toContain(
      'never complaint: no thread goes into careful mode for being asked too much',
    );
  });
});
