import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./ports.js', () => ({ agentSessionsPorts: () => ({}) }));

const { finalizeScheduleSessionFailure } = await import('./session-failure.js');
const { clearRoomModelLimits, pickRoomModel, ROOM_AGENT_MODEL, ROOM_AGENT_FALLBACK_MODEL } =
  await import('./room-model.js');

const LIMIT = "You've reached your Fable limit. Switch to another model to continue.";

describe('a room session that ended on its model usage limit (ISS-1763)', () => {
  beforeEach(clearRoomModelLimits);

  it('is classified a usage limit naming the model, and the next room turn runs on the second model', async () => {
    const set: Record<string, unknown> = {};
    const out = await finalizeScheduleSessionFailure({
      sessionId: 's-1',
      messages: [{ role: 'assistant', content: LIMIT }],
      note: null,
      baseMetadata: { supportRoom: { roomId: 'r' }, answeringModel: ROOM_AGENT_MODEL },
      set,
    });
    expect(out.cause).toBe('provider_usage_limit');
    expect(set.failureReason).toBe('provider_usage_limit');
    expect(String(set.failureDetail)).toContain('Fable');
    expect(set.metadata).toMatchObject({ limitedModel: ROOM_AGENT_MODEL });
    expect(pickRoomModel()).toEqual({ model: ROOM_AGENT_FALLBACK_MODEL, fellBack: true });
  });

  it('a session that is no room leaves the room pin alone', async () => {
    await finalizeScheduleSessionFailure({
      sessionId: 's-2',
      messages: [{ role: 'assistant', content: LIMIT }],
      note: null,
      baseMetadata: {},
      set: {},
    });
    expect(pickRoomModel().fellBack).toBe(false);
  });
});
