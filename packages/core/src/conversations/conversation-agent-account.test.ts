// A room agent's turn on a paired box is minted for the organization's room-agent account, never as
// the asker (REQ-137 BC-4, ISS-1993): the dispatch names the agent kind the session writes as.
// The session kernel is a fake; the real account is read in tests/integration/room-agent-identity-e2e.test.ts.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const minted: Array<Record<string, unknown>> = [];

vi.mock('../db/client.js', () => ({ db: {} }));
vi.mock('../agent-sessions/index.js', () => ({
  pickTurnCredentialDevice: async () => 'd-1',
  noTurnCredentialDeviceReason: async () => 'no-device',
  resolveSessionAuthority: async () => ({ ok: true, value: { authority: {}, menu: [] } }),
  createChatSessionRow: async (input: { metadata: Record<string, unknown> }) => ({
    id: 's-1',
    metadata: input.metadata,
  }),
  mintSessionCredential: async (args: Record<string, unknown>) => {
    minted.push(args);
    return 'turn-token';
  },
  dispatchChatTurn: async () => ({ id: 's-1' }),
  transitionSessions: async () => ({ rows: [] }),
}));
vi.mock('../lib/data-egress.js', () => ({
  egressShown: async (_p: string, _k: string, shown: Record<string, unknown>) => shown,
}));
vi.mock('../issues/index.js', () => ({
  computeProjectProgress: async () => null,
  buildProgressFactsBlock: () => '',
}));
vi.mock('./conversation-agent-read.js', () => ({
  hasInFlightConversationAgentTurn: async () => false,
  channelReceiverOf: async () => null,
}));

const { startConversationAgentTurn } = await import('./conversation-agent.js');


beforeEach(() => {
  minted.length = 0;
});

describe('a room agent turn', () => {
  it('mints its session credential as the room-agent account', async () => {
    const out = await startConversationAgentTurn({
      venue: { adapter: 'web', externalId: 'room', shape: 'direct', projectId: 'p-1' },
      conversationId: 'c-1',
      windowId: 'w-1',
      deliveryKey: 'window:w-1',
      project: { id: 'p-1', slug: 'p' },
      handleName: 'forge',
      question: 'where does the export break?',
      asker: { userId: 'u-1', viaTokenId: null },
      persona: 'persona',
      door: 'web-agent-completion',
      replies: { dedup: 'd', noDevice: 'n', failed: 'f' },
    });
    expect(out.started).toBe(true);
    expect(minted).toHaveLength(1);
    expect(minted[0]).toMatchObject({ agent: 'room-agent' });
  });
});
