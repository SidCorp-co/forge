/**
 * The two clocks of a declared run that went quiet (ISS-2136, thread decision BC-9): 45 minutes with no
 * sign of work makes it a suspected zombie and its master is told; a further 30 minutes with no sign
 * and no answer ends the declaration. A pure reading: `silent-run-reaper.ts` gathers the facts and
 * acts on the verdict, so the clocks are testable without a database.
 */

/** No commit, transcript growth or lease write for this long: the run is a suspected zombie. */
export const SUSPECT_AFTER_MS = 45 * 60_000;
/** A suspect whose master has not answered, and which showed no sign, for this much longer is ended. */
export const SUSPECT_ANSWER_MS = 30 * 60_000;

export type SilentRunVerdict =
  | { act: 'none' }
  /** the run showed a sign after it was marked: the mark and its notice are withdrawn */
  | { act: 'clear' }
  | { act: 'suspect' }
  | { act: 'end' };

export function silentRunVerdict(args: {
  now: Date;
  /** The latest sign of work core can see: a lease write, transcript growth, or the master's answer. */
  lastSignAt: Date;
  /** When the run was marked a suspect, if it is. */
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
