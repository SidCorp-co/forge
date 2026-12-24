// ISS-2046 criterion 1: the incident door takes every id the room tooling prints for a message.
// @direct-test-of packages/core/src/support/room-incident-record.ts

import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  conv: vi.fn(),
  action: vi.fn(),
  keep: vi.fn(),
}));

// the two id tables the door reads: a conversation message first, a support action second
vi.mock('../db/client.js', async () => {
  const { conversationMessages } = await import('../db/schema-conversations.js');
  return {
    db: {
      select: () => ({
        from: (table: unknown) => ({
          where: () => ({
            limit: async () => (table === conversationMessages ? m.conv() : m.action()),
          }),
        }),
      }),
    },
  };
});
vi.mock('./store.js', () => ({ roomsOfProject: async () => [{ id: 'r1', rid: 'ROOM' }] }));
vi.mock('./room-incident-watch.js', () => ({ tellSoon: vi.fn() }));
vi.mock('./room-incident-store.js', () => ({
  botWriters: async () => () => false,
  linesOf: async () => [
    {
      messageId: 'chat-18-33',
      thread: 't1',
      text: 'I already answered that',
      who: 'member',
      author: 'digital',
      authorKey: 'u1',
      at: '2026-12-23T18:33:15.000Z',
    },
  ],
  quoteOf: (l: unknown) => l,
  postsBefore: async () => [],
  keepIncident: async (...a: unknown[]) => {
    m.keep(...a);
    return { id: 'inc' };
  },
  incidentView: (r: unknown) => r,
}));

import { recordIncident } from './room-incident-record.js';

const TRANSCRIPT = '3f0c1a52-1b0e-4d57-9a43-6f0d3f4d9a10';
const body = (id: string) => ({
  rid: 'ROOM',
  signal: 'answer_already_given' as const,
  messages: [id],
});

beforeEach(() => {
  vi.clearAllMocks();
  m.conv.mockResolvedValue([]);
  m.action.mockResolvedValue([]);
});

describe('the incident door reads a message by any id the room tooling prints', () => {
  it('green: the chat message id records the incident', async () => {
    expect((await recordIncident('p', body('chat-18-33'))).ok).toBe(true);
  });

  it('red first: the transcript id of the same message (the one `place` hands out) is not refused', async () => {
    m.conv.mockResolvedValue([{ chat: 'chat-18-33' }]);
    const out = await recordIncident('p', body(TRANSCRIPT));
    expect(out.ok).toBe(true);
    expect(m.keep).toHaveBeenCalledTimes(1);
  });

  it('negative: an id no stored message owns is still refused by name, quoting what was sent', async () => {
    const out = await recordIncident('p', body(TRANSCRIPT));
    expect(out.ok).toBe(false);
    if (!out.ok) {
      expect(out.refusals[0]?.code).toBe('ROOM_INCIDENT_MESSAGE_UNKNOWN');
      expect(out.refusals[0]?.detail).toContain(TRANSCRIPT);
    }
  });
});
