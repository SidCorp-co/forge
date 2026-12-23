// An escalation's investigating session writes as the organization's room-agent account, the
// linked asker kept behind it (REQ-137 BC-4, ISS-1993). The session kernel is a fake; the real
// account is read in tests/integration/room-agent-identity-e2e.test.ts.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const minted: Array<Record<string, unknown>> = [];

vi.mock('../../db/client.js', () => ({ db: {} }));
vi.mock('../../agent-sessions/index.js', () => ({
  pickTurnCredentialDevice: async () => 'd-1',
  noTurnCredentialDeviceReason: async () => 'no-device',
  resolveSessionAuthority: async () => ({ ok: true, value: { authority: {}, menu: [] } }),
  createChatSessionRow: async () => ({ id: 's-1' }),
  mintSessionCredential: async (args: Record<string, unknown>) => {
    minted.push(args);
    return 'turn-token';
  },
  dispatchChatTurn: async () => ({ id: 's-1' }),
  transitionSessions: async () => ({ rows: [] }),
}));
vi.mock('./room-replies.js', () => ({ hasInFlightRoomSession: async () => false }));

const { startEscalation } = await import('./escalation.js');

beforeEach(() => {
  minted.length = 0;
});

describe('an escalation session', () => {
  it('mints its credential as the room-agent account', async () => {
    const out = await startEscalation({
      projectId: 'p-1',
      project: { id: 'p-1', slug: 'p' },
      connectionId: 'c-1',
      rid: 'r-1',
      botName: 'forge',
      question: 'where does the export break?',
      shape: 'direct',
      asker: { userId: 'u-1', viaTokenId: null },
    });
    expect(out).toEqual({ started: true, sessionId: 's-1' });
    expect(minted[0]).toMatchObject({ agent: 'room-agent' });
  });
});
