import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearRoomModelLimits,
  markRoomModelLimited,
  pickRoomModel,
  ROOM_AGENT_FALLBACK_MODEL,
  ROOM_AGENT_MODEL,
} from './room-model.js';

// ISS-1763: the pinned room model's usage limit must not silence the rooms.
describe('pickRoomModel', () => {
  const now = new Date('2026-12-11T08:00:00Z');
  beforeEach(clearRoomModelLimits);

  it('runs the pinned model while it is not limited', () => {
    expect(pickRoomModel(now)).toEqual({ model: ROOM_AGENT_MODEL, fellBack: false });
  });

  it('falls back to the second model while the pinned one is limited, and returns after the reset', () => {
    markRoomModelLimited(ROOM_AGENT_MODEL, new Date('2026-12-11T09:00:00Z'), now);
    expect(pickRoomModel(now)).toEqual({ model: ROOM_AGENT_FALLBACK_MODEL, fellBack: true });
    expect(pickRoomModel(new Date('2026-12-11T09:00:01Z')).fellBack).toBe(false);
  });

  it('assumes a bounded limit where the provider printed no reset', () => {
    markRoomModelLimited(ROOM_AGENT_MODEL, null, now);
    expect(pickRoomModel(new Date(now.getTime() + 29 * 60_000)).fellBack).toBe(true);
    expect(pickRoomModel(new Date(now.getTime() + 31 * 60_000)).fellBack).toBe(false);
  });

  it('with both limited tries the pinned model, so its failure is classified and told', () => {
    markRoomModelLimited(ROOM_AGENT_MODEL, null, now);
    markRoomModelLimited(ROOM_AGENT_FALLBACK_MODEL, null, now);
    expect(pickRoomModel(now)).toEqual({ model: ROOM_AGENT_MODEL, fellBack: false });
  });
});

describe('no room model answers (ISS-1766)', () => {
  it('is true only while both models are known limited', async () => {
    const m = await import('./room-model.js');
    m.clearRoomModelLimits();
    m.markRoomModelLimited(m.ROOM_AGENT_MODEL, null);
    expect(m.noRoomModelAnswers()).toBe(false);
    m.markRoomModelLimited(m.ROOM_AGENT_FALLBACK_MODEL, null);
    expect(m.noRoomModelAnswers()).toBe(true);
    m.clearRoomModelLimits();
  });
});
