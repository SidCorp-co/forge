// The model a support room's agent runs on, pinned in this one place (ISS-1605, REQ-120 BC-3).
// The runner passes `--model` only when the frame names one, so a frame without it ran on whatever
// default the box held. `chat-turn.ts:planTurn` reads this for every room session,
// whatever a caller asks; the master, run and judge roles are not read here.

export const ROOM_AGENT_MODEL = 'claude-opus-5-5';

// A usage limit on the pinned model must not silence every room (ISS-1763). The second model answers
// while the first is known limited. What is known lives in this process only: a restart forgets it,
// costs one failed start, and the failure is classified and told again, so nothing is read from a
// stale record. A limit that printed a reset time lasts until it, else `LIMIT_ASSUMED_MS`.
export const ROOM_AGENT_FALLBACK_MODEL = 'claude-sonnet-5-5';

const LIMIT_ASSUMED_MS = 30 * 60_000;
const limitedUntil = new Map<string, number>();

/** A room session on `model` ended on its usage limit: the next turns avoid it until `resetAt`. */
export function markRoomModelLimited(model: string, resetAt: Date | null, now = new Date()): void {
  const until = resetAt && resetAt > now ? resetAt.getTime() : now.getTime() + LIMIT_ASSUMED_MS;
  limitedUntil.set(model, until);
}

export function roomModelIsLimited(model: string, now = new Date()): boolean {
  const until = limitedUntil.get(model);
  if (until === undefined) return false;
  if (until <= now.getTime()) {
    limitedUntil.delete(model);
    return false;
  }
  return true;
}

/**
 * The model a room turn runs on, and whether it is the fallback. The pinned model unless it is known
 * limited; then the second one. Both limited is no model that can answer: the pinned one is tried
 * and its failure is classified and told, never hidden.
 */
export function pickRoomModel(now = new Date()): { model: string; fellBack: boolean } {
  if (
    !roomModelIsLimited(ROOM_AGENT_MODEL, now) ||
    roomModelIsLimited(ROOM_AGENT_FALLBACK_MODEL, now)
  ) {
    return { model: ROOM_AGENT_MODEL, fellBack: false };
  }
  return { model: ROOM_AGENT_FALLBACK_MODEL, fellBack: true };
}

/** Whether neither room model can answer now: the pinned one and the second are both known limited. */
export function noRoomModelAnswers(now = new Date()): boolean {
  return (
    roomModelIsLimited(ROOM_AGENT_MODEL, now) && roomModelIsLimited(ROOM_AGENT_FALLBACK_MODEL, now)
  );
}

/** Test seam: forget what is known limited. */
export function clearRoomModelLimits(): void {
  limitedUntil.clear();
}
