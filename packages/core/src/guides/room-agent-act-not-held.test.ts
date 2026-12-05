// ISS-1600: a room agent asked to join a group (a connection write its role holds no act for)
// answered another question and said nothing of the join, so the owner believed it done. The guide
// and the case_say card teach the same line: an act asked for and not held is said in that same
// reply and handed on through support.case_say, never dropped.
import { describe, expect, it } from 'vitest';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { CASE_ACT_CARDS } from '../support/case-cards.js';
import { getGuide } from './registry.js';
import { servedGuideBody } from './served.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });
const guide = getGuide('room-agent');
const flat = (text: string) => text.split(/\s+/).join(' ');
const prose = flat(guide ? servedGuideBody(guide) : '');

describe('a room agent asked for an act it does not hold says so and hands it on (ISS-1600)', () => {
  it('guide: the act asked for and not held is answered in the same reply and sent in a case', () => {
    expect(prose).toContain('### An act you do not hold');
    expect(prose).toContain(
      'An act you are asked for and do not hold (join or bind a room, add a channel to a connection) is answered in that same reply, never dropped and never swapped for another answer',
    );
    expect(prose).toContain(
      "send it first with support.case_say { title, body, thread, waitOn: { role: master } }, then say you cannot do it yourself and that it is with the one who can; in the owner's room name the master as who can do it, in a users' room name no one",
    );
  });

  it('case_say card: a situation of its own carries the same line', () => {
    const own = CASE_ACT_CARDS.case_say.situations.find((s) =>
      s.when.includes('an act you do not hold (join or bind a room)'),
    );
    expect(own?.do).toContain(
      'support.case_say { title, body, thread, waitOn: { role: master } }, and in that same reply say you cannot make it yourself',
    );
  });
});
