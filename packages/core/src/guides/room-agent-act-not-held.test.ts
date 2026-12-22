// ISS-1600: a room agent asked to join a group (a connection write its role holds no act for)
// answered another question and said nothing of the join, so the owner believed it done. The guide
// and the case_say card teach the same line: an act asked for and not held is said in that same
// reply and handed on through support.case_say, never dropped.
import { describe, expect, it } from 'vitest';
import { guideAsRead } from '../../tests/helpers/room-agent-guide.fixture.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { CASE_ACT_CARDS } from '../support/case-cards.js';
import { roomConductLines, SHOW_HOW } from '../support/room-conduct.js';
import { servedGuideBody } from './served.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });
const guide = guideAsRead('room-agent');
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

  it('the brief map line (the one a room agent reads every turn) carries it and no line forbids saying it', () => {
    const line = roomConductLines('http://w').find((l) =>
      l.includes('When someone instructs or rules'),
    );
    expect(line).toContain(
      'an act you do not hold (join or bind a room) goes the same way at once, and that same reply says you cannot make it yourself',
    );
    expect(line).not.toContain('what you or this room may not do');
    const refusals = CASE_ACT_CARDS.case_say.situations.find((s) =>
      s.when.startsWith('Forge refuses an act'),
    );
    expect(refusals?.when).not.toContain('your role does not hold it');
  });

  it('the brief line for a how-to names the walk or the master check, and no steps with neither (ISS-1580)', () => {
    expect(SHOW_HOW).toContain(
      'each step seen in that look or checked by your master in a case; with neither, say so and give no steps',
    );
  });
});
