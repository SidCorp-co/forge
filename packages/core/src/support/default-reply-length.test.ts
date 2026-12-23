// @direct-test-of packages/core/src/support/room-conduct.ts
// @direct-test-of packages/core/src/support/prompt.ts
// @direct-test-of packages/core/drizzle/migrations/0768_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql
// ISS-1414 (FB-823, lesson L-92): a room had no default reply length, a person's ask to be answered
// shorter held for one reply only, and a how-to named neither the screen nor its steps; the reply
// audit kept failing the same room. One brief line says the length once, the guide says where the
// person's ask is kept and that it holds, and the how-to names the screen or command and its steps.

import { describe, expect, it } from 'vitest';
import { ROOM_AGENT_GUIDE } from '../../tests/helpers/room-agent-guide.fixture.js';
import { supportBrief } from './prompt.js';
import { roomConductLines, SHOW_HOW } from './room-conduct.js';

const flat = (s: string): string => s.split(/\s+/).join(' ');
const guide = flat(ROOM_AGENT_GUIDE.body);
const brief = supportBrief({ projectName: 'P', product: null, tools: [] });

describe('a room agent answers short by default, keeps how a person wants to be answered, and names the how-to (ISS-1414)', () => {
  it('the brief map carries one line for the default length and the how-to, and the persona rules no longer say it a second time', () => {
    expect(roomConductLines('http://w')).toContain(SHOW_HOW);
    expect(SHOW_HOW).toContain(
      '- When you answer: the outcome first, only what they need; no version unless asked, source or read time; a how-to: look first (support.look)',
    );
    expect(SHOW_HOW).toContain('numbered steps naming the screen or command');
    expect(brief).toContain(SHOW_HOW);
    expect(brief).not.toContain('be short;');
  });

  it('the guide has a person’s ask about how they are answered kept where later sessions read it, holding until they change it', () => {
    expect(guide).toContain('or how they want to be answered: shorter, no background, a language');
    expect(guide).toContain(
      'support.rule where they are a confirmed member or the owner, else support.keep for this room under the topic `how-to-answer`',
    );
    expect(guide).toContain(
      'it holds for every later reply in the room until they change it, and you apply it before your own default',
    );
  });

  it('the guide’s how-to line names the screen or command first, and a description of the feature alone is none', () => {
    expect(guide).toContain(
      'each naming the screen or command first and then what to press and where',
    );
    expect(guide).toContain('a description of the feature alone is no how-to');
  });
});
