// The most replies to one message of a person inside a window (ISS-1534): the burst the room rules count.

/** The most replies to one person inside any window of `minutes`: sorted times, a sliding window. */
export function maxInWindow(times: readonly Date[], minutes: number): number {
  const t = times.map((d) => d.getTime()).sort((a, b) => a - b);
  const span = minutes * 60_000;
  let best = 0;
  for (let i = 0, j = 0; i < t.length; i += 1) {
    while ((t[i] as number) - (t[j] as number) > span) j += 1;
    best = Math.max(best, i - j + 1);
  }
  return best;
}
