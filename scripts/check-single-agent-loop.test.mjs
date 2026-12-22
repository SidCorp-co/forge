// @direct-test-of scripts/check-single-agent-loop.mjs

import { describe, expect, it } from 'vitest';
import { faultsIn, ownerFrames } from './check-single-agent-loop.mjs';

describe('every agent turn runs through one loop (ISS-2027)', () => {
  it('refuses a second emitter of a box frame, naming the file and the frame', () => {
    const planted = "export const frame = { event: 'agent:send', text };\n";
    expect(faultsIn('packages/core/src/support/own-loop.ts', planted)).toEqual([
      {
        rel: 'packages/core/src/support/own-loop.ts',
        line: 1,
        how: 'emits the box frame agent:send',
      },
    ]);
  });

  it('lets the owner emit, and a comment or a string that is no frame is no fault', () => {
    expect(
      faultsIn('packages/core/src/agent-sessions/chat-turn.ts', "event: 'agent:start'"),
    ).toEqual([]);
    expect(
      faultsIn('packages/core/src/x.ts', "// event: 'agent:start'\nconst a = 'agent:send';\n"),
    ).toEqual([]);
  });

  it('reads the owner for both frames', () => {
    expect(ownerFrames("event: 'agent:send',\nevent: 'agent:start',")).toEqual(
      new Set(['send', 'start']),
    );
  });
});
