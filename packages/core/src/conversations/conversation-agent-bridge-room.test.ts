// @direct-test-of packages/core/src/conversations/conversation-agent-bridge.ts
// @direct-test-of packages/core/src/conversations/window-owed.ts
// ISS-2111 c16: the failed-turn line and the held-reply notice reached Rocket.Chat rooms at dev.1157.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { facts } from '../messaging/facts.js';

const stamps: Array<{ field: string; value: unknown }> = [];
const owed: { windowId: string; failure: string }[] = [];
const roomPosts: string[] = [];
const recorded: string[] = [];
let deliver: ((session: unknown) => Promise<void>) | null = null;
let transcript: unknown[] = [];

vi.mock('../agent-sessions/index.js', async () => {
  const { messageRoleToTurnRole } = await import('../agent-sessions/turns-helpers.js');
  return {
    messageRoleToTurnRole,
    claimSessionMarker: async () => true,
    readTranscript: async () => transcript,
    stampSessionMarker: async (_id: string, _key: string, stamp: Record<string, unknown>) => {
      for (const [field, value] of Object.entries(stamp)) stamps.push({ field, value });
    },
    setSessionMarkerField: async (_id: string, _key: string, field: string, value: unknown) => {
      stamps.push({ field, value });
    },
    provideTerminalSessionBridge: (_marker: string, fn: (s: unknown) => Promise<void>) => {
      deliver = fn;
    },
  };
});
vi.mock('../messaging/gather.js', () => ({
  gatherFacts: async () =>
    facts({
      prefix: 'ISS',
      prefixes: ['ISS'],
      knownIssueIds: new Set(),
      knownIssueSeqs: new Set(),
      issueRows: new Map(),
      progress: { total: 1, shipped: 0, inFlight: 0, remaining: 1, closedUnshipped: 0 },
    }),
}));
vi.mock('./conversation-agent-stage.js', () => ({
  agentTurnOfSession: async () => ({
    found: true,
    answersRoom: true,
    turn: { conversationId: 'c', question: 'q', settled: true, staged: [] },
  }),
}));
vi.mock('./conversation-agent-failover.js', () => ({
  redispatchConversationAgentTurn: async () => ({ ok: false, status: 'exhausted' }),
}));
vi.mock('./transcript.js', () => ({
  recordSilence: async () => undefined,
  recordDeliveredReply: async (row: { text: string }) => {
    recorded.push(row.text);
  },
}));
vi.mock('./window-owed.js', () => ({
  oweHandedWindow: async (windowId: string, failure: string) => {
    owed.push({ windowId, failure });
    return true;
  },
}));

const { registerConversationAgentBridge } = await import('./conversation-agent-bridge.js');
const { registerConversationTransport } = await import('./ports.js');

registerConversationTransport({
  adapter: 'rocketchat',
  deliver: async (_venue, message) => {
    roomPosts.push(message.text);
    return { messageId: 'rc-1' };
  },
  fetchHistory: async () => [],
});
registerConversationAgentBridge();

const EMPTY_PROMISE = 'Mình sẽ kiểm tra lại độ rộng panel và báo lại bạn sau.'; // i18n-allow: an empty promise the screen holds
const PLAIN = 'The export now carries the draft rows.';
const AT = new Date('2026-12-26T09:00:00.000Z');

function inRoom(status: string, failureReason: string | null = null) {
  return {
    id: '92e53ef1-2ffd-4b4d-bb6e-03213f8f995f',
    projectId: 'd1bb4907-74d9-4228-85ff-76121523af7d',
    status,
    failureReason,
    createdAt: AT,
    dispatchedAt: AT,
    updatedAt: AT,
    metadata: {
      conversationAgent: {
        door: 'agent-chat-completion',
        venue: {
          adapter: 'rocketchat',
          externalId: 'chat.test G1 t1',
          shape: 'group',
          projectId: 'p-1',
        },
        conversationId: '218168c7-41da-4ec2-9f3a-903d5af29aeb',
        windowId: 'w-1',
        deliveryKey: 'window:w-1',
        asker: { userId: 'u-asker', viaTokenId: null },
        replies: { dedup: 'd', failed: 'the door failure sentence', noDevice: 'n' },
      },
    },
  };
}

const said = (content: string) => [{ type: 'assistant', content, toolCalls: [] }];
const stamped = (field: string) => stamps.filter((s) => s.field === field).map((s) => s.value);

beforeEach(() => {
  stamps.length = 0;
  owed.length = 0;
  roomPosts.length = 0;
  recorded.length = 0;
});

describe('a room turn that could not answer posts no sentence of core', () => {
  it.each([
    ['crashed', () => inRoom('failed', 'agent_killed')],
    ['left no reply', () => inRoom('completed')],
    ['ended unnamed', () => inRoom('failed', 'provider_overloaded')],
  ])('a turn that %s posts nothing in the room and owes its window again', async (_why, make) => {
    transcript = [];
    await deliver?.(make());
    expect(roomPosts).toEqual([]);
    expect(recorded).toEqual([]);
    expect(owed).toHaveLength(1);
    expect(owed[0]?.windowId).toBe('w-1');
    expect(stamped('failure')).toEqual([owed[0]?.failure]);
    expect(stamped('deliveredAt')).toHaveLength(1);
  });

  it('a held reply posts no notice in the room, stays on the marker, and owes its window again', async () => {
    transcript = said(EMPTY_PROMISE);
    await deliver?.(inRoom('completed'));
    expect(roomPosts).toEqual([]);
    const [held] = stamped('held') as Array<{ text: string; refusals: Array<{ rule: string }> }>;
    expect(held?.text).toBe(EMPTY_PROMISE);
    expect(held?.refusals.map((r) => r.rule)).toEqual(['no-empty-promise']);
    expect(owed[0]?.failure).toContain('(no-empty-promise)');
    expect(stamped('failure')).toEqual([]);
  });

  it('a passing reply still goes to the room as written', async () => {
    transcript = said(PLAIN);
    await deliver?.(inRoom('completed'));
    expect(roomPosts).toEqual([PLAIN]);
    expect(owed).toEqual([]);
  });
});
