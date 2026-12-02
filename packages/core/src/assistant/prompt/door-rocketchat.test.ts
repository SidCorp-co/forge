// @direct-test-of packages/core/src/assistant/prompt/door-rocketchat.ts
// Owner, 2026-12-02: Babo's long chat replies came out as one dense paragraph (SidCRM, 04:12Z to
// 04:25Z: four replies of 400 to 900 characters with no line break); the door line said only 'Plain
// chat text, no markdown headers.' and taught no layout.

import { describe, expect, it } from 'vitest';
import { ROCKETCHAT_DOOR_LAYER } from './door-rocketchat.js';

describe('the Rocket.Chat door teaches how to lay a reply out', () => {
  const text = ROCKETCHAT_DOOR_LAYER.text;

  it('puts the answer first, breaks a long reply into lines, and names the choice and bold forms', () => {
    expect(text).toContain('never as one block of prose');
    expect(text).toContain('the answer first, on its own line');
    expect(text).toContain(
      'past about two sentences, short lines or "- " items with a blank line between parts',
    );
    expect(text).toContain(
      'a choice as numbered options, one per line, your recommendation marked',
    );
    expect(text).toContain('*bold* only for the one thing to act on');
    expect(text).toContain('no headers, no tables');
  });

  it('no longer carries the bare headers-only line beside it', () => {
    expect(text).not.toContain('- Plain chat text, no markdown headers.');
  });
});
