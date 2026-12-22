// REQ-143 BC-1: the lookup is a fake here; tests/integration/conversation-tree-receiver-e2e.test.ts reads it from a database.

import { beforeEach, describe, expect, it, vi } from 'vitest';

type Created = { parentSessionId?: string; claudeSessionId?: string };
const created: Created[] = [];
const prompts: string[] = [];
let device = 'd-1';
let receiver: { sessionId: string; claudeSessionId: string; deviceId: string | null } | null = null;

vi.mock('../db/client.js', () => ({ db: {} }));
vi.mock('../agent-sessions/index.js', () => ({
  pickTurnCredentialDevice: async () => device,
  noTurnCredentialDeviceReason: async () => 'no-device',
  resolveSessionAuthority: async () => ({ ok: true, value: { authority: {}, menu: [] } }),
  createChatSessionRow: async (input: Created & { metadata: Record<string, unknown> }) => {
    created.push({
      ...(input.parentSessionId ? { parentSessionId: input.parentSessionId } : {}),
      ...(input.claudeSessionId ? { claudeSessionId: input.claudeSessionId } : {}),
    });
    return { id: 's-new', metadata: input.metadata };
  },
  mintSessionCredential: async () => 'turn-token',
  dispatchChatTurn: async (turn: { message: string }) => {
    prompts.push(turn.message);
    return { id: 's-new' };
  },
  transitionSessions: async () => ({ rows: [] }),
}));
vi.mock('./tree-completion.js', () => ({
  windowPlacement: async () => ({ found: true, checked: 1, unplaced: [{ id: 'm-1', seq: 1 }] }),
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
  channelReceiverOf: async () => receiver,
}));

const { startConversationAgentTurn } = await import('./conversation-agent.js');

const turn = () =>
  startConversationAgentTurn({
    venue: { adapter: 'web', externalId: 'room', shape: 'direct', projectId: 'p-1' },
    conversationId: 'c-1',
    windowId: 'w-1',
    deliveryKey: 'window:w-1',
    project: { id: 'p-1', slug: 'p' },
    handleName: 'forge',
    question: 'and the export?',
    asker: { userId: 'u-1', viaTokenId: null },
    persona: 'PERSONA-TEXT',
    conversationContext: 'EARLIER-MESSAGES',
    door: 'web-agent-completion',
    replies: { dedup: 'd', noDevice: 'n', failed: 'f' },
  });

beforeEach(() => {
  created.length = 0;
  prompts.length = 0;
  device = 'd-1';
  receiver = null;
});

describe("a room's receiver session", () => {
  it('starts a room with no receiver afresh: persona and history in, nothing resumed', async () => {
    await turn();
    expect(created).toEqual([{}]);
    expect(prompts[0]).toContain('PERSONA-TEXT');
    expect(prompts[0]).toContain('EARLIER-MESSAGES');
    expect(prompts[0]).toContain('/api/conversations/c-1/tree');
    expect(prompts[0]).toContain('(nothing to add)');
  });

  it("resumes the room's thread on the box that kept it, leaving out what it already holds", async () => {
    receiver = { sessionId: 's-prev', claudeSessionId: 'claude-prev', deviceId: 'd-1' };
    await turn();
    expect(created).toEqual([{ parentSessionId: 's-prev', claudeSessionId: 'claude-prev' }]);
    expect(prompts[0]).not.toContain('PERSONA-TEXT');
    expect(prompts[0]).not.toContain('EARLIER-MESSAGES');
    expect(prompts[0]).toContain('and the export?');
  });

  it('starts the thread afresh, chained to the receiver, where another box answers', async () => {
    receiver = { sessionId: 's-prev', claudeSessionId: 'claude-prev', deviceId: 'd-other' };
    await turn();
    expect(created).toEqual([{ parentSessionId: 's-prev' }]);
    expect(prompts[0]).toContain('PERSONA-TEXT');
    expect(prompts[0]).toContain('EARLIER-MESSAGES');
  });
});
