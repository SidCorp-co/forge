// @direct-test-of packages/core/src/support/health.ts
import { describe, expect, it } from 'vitest';
import { UNANSWERED_TURNS_FOR_CAUSE, unansweredTurnsCause } from './health.js';

// ISS-1791: roomHealth read healthy while a resident session's turns all completed unanswered.
describe('the unanswered-turns cause of a room (ISS-1791)', () => {
  it('names the cause once the turns that completed unanswered reach the count', () => {
    const at = new Date('2026-12-12T16:26:00Z');
    const why = unansweredTurnsCause(UNANSWERED_TURNS_FOR_CAUSE, at);
    expect(why).toContain('completed with no reply');
    expect(why).toContain('2026-12-12T16:26:00.000Z');
  });
  it('is no cause for one odd turn, or for none', () => {
    expect(unansweredTurnsCause(UNANSWERED_TURNS_FOR_CAUSE - 1, new Date())).toBeNull();
    expect(unansweredTurnsCause(0, null)).toBeNull();
  });
});
