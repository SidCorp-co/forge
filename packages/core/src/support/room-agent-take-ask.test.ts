// @direct-test-of packages/core/drizzle/migrations/0792_the_room_agent_guide_teaches_taking_an_ask_in_the_persons_words.sql
// ISS-1855 (REQ-130 BC-4): the room agent is taught, in the brief and the guide it reads as it acts, to take an
// ask by naming the person, answering in their words and marking the reply `tookAsk`, and never to ask again what
// a person already answered. Red without the literals: the brief has no such line, the guide no such paragraph.

import { describe, expect, it } from 'vitest';
import { ROOM_AGENT_GUIDE } from '../../tests/helpers/room-agent-guide.fixture.js';
import { supportBrief, TAKE_AN_ASK } from './prompt.js';

const flat = (s: string) => s.replace(/\s+/g, ' ');

describe('a room agent is taught to take an ask (ISS-1855)', () => {
  it('the brief names tookAsk, the person, their words and the no-repeat rule', () => {
    const brief = flat(supportBrief({ projectName: 'P', product: null, tools: [] }));
    expect(brief).toContain(flat(TAKE_AN_ASK));
    for (const part of [
      'tookAsk',
      'name them as written',
      'in their own words',
      'never asked again',
    ])
      expect(brief).toContain(part);
  });

  it('the seeded guide teaches the same, through the existing act only', () => {
    const guide = flat(ROOM_AGENT_GUIDE.body);
    expect(guide).toContain('An ask you were given is taken, never echoed');
    expect(guide).toContain('Mark that reply `tookAsk` on support.reply');
    expect(guide).toContain('used, never asked a second time');
  });
});
