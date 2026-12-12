/**
 * ISS-1786: a peer read lets the room agent read a peer's case, and never holds a seat in it.
 *
 * @direct-test-of packages/core/src/cases/access.ts
 */

import { describe, expect, it, vi } from 'vitest';

vi.mock('../permissions/index.js', () => ({
  actorFor: () => ({}),
  projectResource: (id: string) => id,
  can: async () => false,
}));

import { caseReader, holdsSeat } from './access.js';

const room = { userId: 'u', agency: 'agent' as const, roomAgentFor: 'home' };

describe('a peer read (ISS-1786)', () => {
  it("reads a case on a peer's project, which no grant of the room reaches", async () => {
    expect(await caseReader({ ...room, peerReadFor: ['sso'] }, ['sso'])).toBe(true);
  });

  it('reads no case of a project that is not a named peer', async () => {
    expect(await caseReader({ ...room, peerReadFor: ['sso'] }, ['catalog'])).toBe(false);
    expect(await caseReader(room, ['sso'])).toBe(false);
  });

  it("holds no seat in a peer's case, so a write stays refused", async () => {
    const actor = { ...room, peerReadFor: ['sso'] };
    expect(await holdsSeat(actor, { role: 'room_agent', projectId: 'sso' })).toBe(false);
    expect(await holdsSeat(actor, { role: 'master', projectId: 'sso' })).toBe(false);
  });
});
