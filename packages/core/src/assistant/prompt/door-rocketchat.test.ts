// @direct-test-of packages/core/src/assistant/prompt/layers.ts
// Owner, 2026-12-02: Babo's long chat replies came out as one dense paragraph (SidCRM, 04:12Z to
// 04:25Z: four replies of 400 to 900 characters with no line break); the door line said only 'Plain
// chat text, no markdown headers.' and taught no layout.

import { describe, expect, it } from 'vitest';
import { rocketChatDoorPersona } from '../door-persona.js';

const text = await rocketChatDoorPersona(
  { projectName: 'Acme', venue: 'answering in a room' },
  { botName: 'Bao', authorUsername: 'linh' },
);

describe('the Rocket.Chat door teaches how to lay a reply out', () => {
  it('puts the answer first, breaks a long reply into lines, and names the choice and bold forms', () => {
    expect(text).toContain('never as one block of prose, and short');
    expect(text).toContain('the answer first, on its own line (a confirmation is that one line)');
    expect(text).toContain('an explanation as "- " items with a blank line between parts');
    expect(text).toContain('a process as numbered steps, one per line, or A → B → C');
    expect(text).toContain('no paragraph past 3 lines');
    expect(text).toContain('a question as numbered options, your recommendation marked');
    expect(text).toContain('*bold* only for the one thing to act on');
    expect(text).toContain('no headers; a small table');
    expect(text).not.toContain('no tables');
  });

  it('no longer carries the bare headers-only line beside it', () => {
    expect(text).not.toContain('- Plain chat text, no markdown headers.');
  });
});
