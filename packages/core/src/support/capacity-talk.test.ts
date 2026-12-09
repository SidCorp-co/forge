// @direct-test-of packages/core/src/support/capacity-talk.ts
import { describe, expect, it } from 'vitest';
import { capacityTalkIn } from './capacity-talk.js';

// ISS-1717 criterion 11: capacity talk is refused in a client room, room sessions included.
describe('capacity talk (rule: no-capacity-talk-in-client-rooms)', () => {
  it('reads the builder limit and a model quota, in English and Vietnamese', () => {
    expect(capacityTalkIn('We only have one builder, so it waits.')).toBe('builder');
    expect(capacityTalkIn('The token budget ran out today')).toBe('token budget');
    expect(capacityTalkIn('Giới hạn builder của dự án')).not.toBeNull(); // i18n-allow: a Vietnamese capacity phrase
  });
  it('reads nothing in a plain answer', () => {
    expect(capacityTalkIn('Your order ships on Friday.')).toBeNull();
  });
});
