// @direct-test-of packages/core/drizzle/migrations/0792_the_room_agent_guide_teaches_taking_an_ask_in_the_persons_words.sql
// ISS-1855 (REQ-130 BC-4): the room agent is taught, in the guide it reads as it acts, to take an
// ask by naming the person, answering in their words and marking the reply `tookAsk`, and never to ask again what
// a person already answered. Red without the paragraph: the guide has no such text.

import { describe, expect, it } from 'vitest';
import { ROOM_AGENT_GUIDE } from '../../tests/helpers/room-agent-guide.fixture.js';

const flat = (s: string) => s.replace(/\s+/g, ' ');

describe('a room agent is taught to take an ask (ISS-1855)', () => {
  it('the seeded guide teaches the same, through the existing act only', () => {
    const guide = flat(ROOM_AGENT_GUIDE.body);
    expect(guide).toContain('An ask you were given is taken, never echoed');
    expect(guide).toContain('Mark that reply `tookAsk` on support.reply');
    expect(guide).toContain('used, never asked a second time');
  });
});
