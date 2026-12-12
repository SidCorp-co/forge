// @direct-test-of packages/core/src/support/room-conduct.ts
// @direct-test-of packages/core/src/support/inject.ts
import { describe, expect, it } from 'vitest';
import { INJECT_LEAD } from './inject.js';
import { INTERRUPT_IS_THE_RUNNERS, roomConductLines } from './room-conduct.js';

// ISS-1790: a message injected mid-turn interrupts the calls in flight, and Claude Code's interrupt
// text read to a room session as a person's stop; it made no tool call for seven hours.
describe('the room agent is taught that an interrupted call is the runner, not a stop', () => {
  it('carries the line, once, in every room brief, naming the text and saying to carry on', () => {
    const lines = roomConductLines('http://w').filter((l) => l.includes('interrupt'));
    expect(lines).toEqual([INTERRUPT_IS_THE_RUNNERS]);
    expect(INTERRUPT_IS_THE_RUNNERS).toContain("The user doesn't want to take this action");
    expect(INTERRUPT_IS_THE_RUNNERS).toContain('never a person telling you to stop');
    expect(INTERRUPT_IS_THE_RUNNERS).toContain('carry on');
  });
  it('says it again in the injected message, where the interruption happens', () => {
    expect(INJECT_LEAD).toContain('runner');
    expect(INJECT_LEAD).toContain("The user doesn't want to take this action");
    expect(INJECT_LEAD).toContain('carry on');
  });
});
