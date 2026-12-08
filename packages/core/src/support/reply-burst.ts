// The counts the room rules read off reply rows (ISS-1534): the most replies to one message of a person inside a window, and the median and percentile of lengths.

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

/** The median of the lengths, the mean of the two middle ones rounded; zero with none. */
export const median = (xs: readonly number[]): number => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2
    ? (s[mid] as number)
    : Math.round(((s[mid - 1] as number) + (s[mid] as number)) / 2);
};

/** The p-th percentile (nearest rank) of the lengths; zero with none. */
export const percentile = (xs: readonly number[], p: number): number => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(p * s.length) - 1))] as number;
};
