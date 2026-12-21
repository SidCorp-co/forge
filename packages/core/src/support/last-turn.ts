// The turn a room last handed its session, in memory (split from `dispatch.ts`, ISS-2014).

/**
 * When each room last handed its session a turn. Read when that turn ends, to tell only the threads
 * it took (and those written into it); core restarting in between leaves it unknown, and the newest
 * hand-over is read instead.
 */
const lastTurn = new Map<string, Date>();
export function noteTurn(roomId: string, at: Date): void {
  lastTurn.set(roomId, at);
}

/** When the room last handed its session a turn, or null where core has not since it started. */
export const lastTurnOf = (roomId: string): Date | null => lastTurn.get(roomId) ?? null;
