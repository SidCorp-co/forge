// @direct-test-of packages/core/drizzle/migrations/0999_a_confirmers_own_instruction_is_the_agreement_and_a_complaint_of_asking_twice_sets_no_careful_mode.sql
// @direct-test-of packages/core/src/support/room-incident-cards.ts

import { describe, expect, it } from 'vitest';
import { seededTeaching } from '../knowledge/teaching-seed.fixture.js';
import { ROOM_INCIDENT_REST_CARDS } from '../support/room-incident-cards.js';

// ISS-2288 c102: #sid-catalog 12-25, a confirmer's instruction was asked again and a complaint of it set careful mode
describe('an instruction from a person who may agree is the agreement (ISS-2288 c102)', () => {
  it('the consent page says so, and a complaint of asking twice sets no careful mode', () => {
    const consent = (seededTeaching().get('guide-room-agent-consent-and-handover')?.body ?? '')
      .split(/\s+/)
      .join(' ');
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
