// What a receiver turn may carry besides the messages to place (ISS-2118 criterion 8): a snapshot's caps, and the one
// bound a changes-only turn shares across its sections, so a busy thread cannot grow a turn past it unnamed.

export const POINTS_MAX_BYTES = 10_000;
export const OTHER_THREADS_SHARE = 0.3;
export const SAME_SUBJECT_MAX_BYTES = 1_000;
export const ASKS_MAX_BYTES = 6_000;
export const DECISIONS_MAX_BYTES = 8_000;
export const TURNS_MAX_BYTES = 10_000;
// a changes-only turn above this says what made it so
export const GROWN_TURN_BYTES = 12_000;
// the sections of a changes-only turn (points, asks, decisions, turns since) share this, across all the turn's threads
export const CHANGES_SECTIONS_MAX_BYTES = 12_000;

export interface SectionCaps {
  points: number;
  asks: number;
  decisions: number;
  turns: number;
}

const SHARES = { points: 0.4, asks: 0.15, decisions: 0.25, turns: 0.2 } as const;
const FLOOR = 600;

export function sectionCaps(changesOnly: boolean, threads: number): SectionCaps {
  if (!changesOnly) {
    return {
      points: POINTS_MAX_BYTES,
      asks: ASKS_MAX_BYTES,
      decisions: DECISIONS_MAX_BYTES,
      turns: TURNS_MAX_BYTES,
    };
  }
  const each = CHANGES_SECTIONS_MAX_BYTES / Math.max(1, threads);
  const of = (share: number, whole: number) =>
    Math.min(whole, Math.max(FLOOR, Math.floor(each * share)));
  return {
    points: of(SHARES.points, POINTS_MAX_BYTES),
    asks: of(SHARES.asks, ASKS_MAX_BYTES),
    decisions: of(SHARES.decisions, DECISIONS_MAX_BYTES),
    turns: of(SHARES.turns, TURNS_MAX_BYTES),
  };
}
