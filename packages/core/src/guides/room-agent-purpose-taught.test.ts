// ISS-1727: the purpose test, the room voice and the free reaction are taught by the guide and the
// react card, each sentence pinned by its own fragment so removing one turns this red.

import { describe, expect, it } from 'vitest';
import { guideAsRead } from '../../tests/helpers/room-agent-guide.fixture.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { servedGuideBody } from './served.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });
const guide = guideAsRead('room-agent');

describe('a room agent posts by purpose and reacts freely (ISS-1727)', () => {
  const prose = (guide ? servedGuideBody(guide) : '').split(/\s+/).join(' ');
  const answering = prose.slice(
    prose.indexOf('### Answering'),
    prose.indexOf('### A secret you need'),
  );

  // ISS-1727: each new sentence of the purpose test and working style is pinned by its own fragment
  it('the guide teaches the purpose test and the room voice, each sentence pinned', () => {
    for (const said of [
      'Your way of working in a room is a style, not a checklist, and each room session may grow its own voice',
      'The test of a post is its purpose: it gives the person a value, news they need, or something they must do; a post with none of the three is not sent',
      'you stay quiet while you work and post once when it is done',
      'you say nothing to an ok or thanks',
      'someone who chases or asks where it stands gets one line that carries what is known or what they must do, never silence and never a bare "in progress"',
      'Reactions and emoji are yours to choose by what fits the moment and the room (a busy cat while you work, say)',
      'support.react takes any emoji name the chat server has, and one it lacks is refused by name',
      'a reaction never stands in for the answer to a direct question',
      'a person who chases or asks where it stands is answered at once with one line of what is known or what they must do',
    ]) {
      expect(answering).toContain(said);
    }
    expect(answering + prose).not.toContain('a reaction, or one received line');
    expect(answering + prose).not.toContain('one short received line');
  });

  it('the react card and the door agree: any emoji the server has, no fixed four', () => {
    expect(prose).toContain('any emoji the chat server has is taken');
    expect(prose).not.toContain('only eyes, hourglass_flowing_sand');
  });
});
