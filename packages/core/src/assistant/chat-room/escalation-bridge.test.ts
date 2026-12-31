// @direct-test-of packages/core/src/assistant/chat-room/escalation-bridge.ts
// @direct-test-of packages/core/src/assistant/chat-room/escalation-synthesis.ts
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  transcript: null as string | null,
  turns: [] as string[],
  reply: '' as string,
  posted: [] as string[],
}));

vi.mock('../../agent-sessions/index.js', () => ({ readTranscript: async () => [] }));
vi.mock('../../conversations/index.js', () => ({ recordDeliveredReplyToVenue: async () => {} }));
vi.mock('../../integrations/rocketchat/index.js', () => ({
  namespaceFromServerUrl: () => 'ns',
  resolveRoomPostAuth: async () => ({ serverUrl: 'https://chat.test' }),
  roomStillBoundTo: async () => true,
  sendFixedReply: async (_t: unknown, text: string) => {
    h.posted.push(text);
    return { messageId: 'm1', text };
  },
}));
vi.mock('./room-replies.js', () => ({
  readRoomReplyMeta: () => ({
    connectionId: 'c1',
    rid: 'R1',
    tmid: null,
    botName: 'Bao',
    question: 'how many orders shipped?',
    askedByUsername: 'bob',
    principalUserId: 'u1',
  }),
  claimRoomReplyDelivery: async () => true,
  extractFinalAssistantText: () => h.transcript,
}));
vi.mock('./persona.js', () => ({ rocketChatPersona: async () => 'persona' }));
vi.mock('../external-chat.js', () => ({
  runExternalChatTurn: async (a: { message: string }) => {
    h.turns.push(a.message);
    return { reply: h.reply, toolCalls: [], progress: [] };
  },
}));
vi.mock('../confab.js', () => ({ correctFalseClaims: (text: string) => ({ text }) }));
vi.mock('../../messaging/reply-screen.js', () => ({
  screenReplyAtDoor: async () => ({ ok: true }),
}));
vi.mock('../../messaging/proven.js', () => ({
  wholeAgentText: (text: string) => text,
  proven: (_door: string, text: string) => ({ text }),
}));
vi.mock('../../db/client.js', () => ({
  db: {
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => [{ slug: 'p', name: 'P' }] }) }),
    }),
  },
}));

const { deliverEscalationReplyOnce } = await import('./escalation-bridge.js');
const session = { id: 's1', projectId: 'p1', status: 'failed', metadata: {} } as never;

beforeEach(() => {
  h.transcript = null;
  h.turns = [];
  h.reply = '';
  h.posted = [];
});

describe('ISS-2111 c16: an escalation with no answer is told by the room agent in its own words', () => {
  it('hands the room agent a turn that says no answer came, and posts only its words', async () => {
    h.reply = 'I could not check the order count yet; please ask again in a few minutes.';
    await deliverEscalationReplyOnce(session);
    expect(h.turns).toHaveLength(1);
    expect(h.turns[0]).toContain('no answer it can stand behind');
    expect(h.posted).toEqual([h.reply]);
  });

  it('posts nothing where the room agent gives no words, rather than a line of core’s', async () => {
    h.reply = '';
    await deliverEscalationReplyOnce(session);
    expect(h.posted).toEqual([]);
  });

  it('keeps no fixed fallback reply in the escalation files', () => {
    for (const f of ['escalation.ts', 'escalation-bridge.ts', 'escalation-synthesis.ts']) {
      const text = readFileSync(new URL(`./${f}`, import.meta.url), 'utf8');
      expect(text, f).not.toMatch(/ESCALATION_FALLBACK_REPLY|FIXED_REPLY_CONSTANT|Xin lỗi/); // i18n-allow: the retired Vietnamese line's opening
    }
  });
});
