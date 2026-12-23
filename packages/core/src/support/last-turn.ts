// The turn a room last handed its session, in memory (split from `dispatch.ts`, ISS-2014).

/**
 * When each room last handed its session a turn. Read when that turn ends, to tell only the threads
 * it took (and those written into it); core restarting in between leaves it unknown, and the newest
 * hand-over is read instead.
 */
const handed = new Map<string, Date[]>();
/** The hand-overs kept per room: the last one that stood, under any still being refused. */
const KEPT = 8;

export function noteTurn(roomId: string, at: Date): void {
  handed.set(roomId, [...(handed.get(roomId) ?? []), at].slice(-KEPT));
}

/**
 * The hand-over at `at` was refused because another turn runs: that turn is still the room's last. Left
 * standing, the refused one made the running turn's own messages read as an older turn's, so its
 * failure gave none of them back (ISS-2089).
 */
export function forgetTurn(roomId: string, at: Date): void {
  handed.set(
    roomId,
    (handed.get(roomId) ?? []).filter((d) => d !== at),
  );
}

/** When the room last handed its session a turn, or null where core has not since it started. */
export const lastTurnOf = (roomId: string): Date | null => handed.get(roomId)?.at(-1) ?? null;
