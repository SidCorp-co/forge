/** No turn row, lease write or master answer for this long: the run is a suspected zombie. */
export const SUSPECT_AFTER_MS = 45 * 60_000;
export const SUSPECT_ANSWER_MS = 30 * 60_000;

export type SilentRunVerdict =
  | { act: 'none' }
  | { act: 'clear' }
  | { act: 'suspect' }
  | { act: 'end' };

export function silentRunVerdict(args: {
  now: Date;
  lastSignAt: Date;
  suspectedAt: Date | null;
}): SilentRunVerdict {
  const { now, lastSignAt, suspectedAt } = args;
  if (suspectedAt) {
    if (lastSignAt.getTime() > suspectedAt.getTime()) return { act: 'clear' };
    return now.getTime() - suspectedAt.getTime() >= SUSPECT_ANSWER_MS
      ? { act: 'end' }
      : { act: 'none' };
  }
  return now.getTime() - lastSignAt.getTime() >= SUSPECT_AFTER_MS
    ? { act: 'suspect' }
    : { act: 'none' };
}

export type SignKind = 'start' | 'declaration' | 'turn row' | 'lease write' | 'master answer';

export interface Sign {
  at: Date | null;
  kind: SignKind;
}

export function latestSign(signs: Sign[]): { at: Date; kind: SignKind } | null {
  let best: { at: Date; kind: SignKind } | null = null;
  for (const s of signs) {
    if (s.at && (!best || s.at.getTime() > best.at.getTime())) best = { at: s.at, kind: s.kind };
  }
  return best;
}
