// @direct-test-of packages/core/src/support/room-incident-cards.ts
import { describe, expect, it } from 'vitest';
import { guideRoutes } from '../guides/routes.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { ROOM_INCIDENT_REST_CARDS } from './room-incident-cards.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });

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

describe('ISS-2283 c126: the served card that records an incident says people talking to each other is no complaint', () => {
  it('reads the rule and its example in guides/doors.md for the incident door', async () => {
    const door = encodeURIComponent('POST /api/projects/:id/support/room-incidents');
    const res = await guideRoutes.request(`/guides/doors.md?door=${door}`);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).toContain(
      'a message one person writes to another, not about you or your work, is no complaint',
    );
    expect(text).toContain(
      'the owner writing “good grief, @yenph, send it here” to a colleague is none',
    );
  });
});
