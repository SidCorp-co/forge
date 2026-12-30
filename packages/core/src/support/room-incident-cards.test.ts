// @direct-test-of packages/core/src/support/room-incident-cards.ts
import { describe, expect, it } from 'vitest';
import { ROOM_INCIDENT_REST_CARDS } from './room-incident-cards.js';

describe('ISS-2287 c26: impatience is a complaint only where the agent is who the person waits on', () => {
  it('the room-incidents card names the check', () => {
    const card = ROOM_INCIDENT_REST_CARDS['POST /api/projects/:id/support/room-incidents'];
    const said = card.situations.map((s) => `${s.when} ${s.do} ${s.watch ?? ''}`).join('\n');
    expect(said).toContain(
      'impatience is a complaint about you only where you are who the person waits on',
    );
    expect(said).toContain('a thread you never spoke in carries none');
  });
});
