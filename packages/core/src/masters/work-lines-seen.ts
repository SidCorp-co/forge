// What core last composed for a project's master, by digest (ISS-1632): the box echoes the digest of
// the work its last nudge was about, and the delta since then is the lines now that the lines under
// that digest did not hold. Held in this process only; a digest it does not know (a restart, another
// instance) is an unknown delta, and the nudge then names the whole of what is owed, never less.

const KEEP = 400;
const seen = new Map<string, readonly string[]>();

const keyOf = (projectId: string, digest: string) => `${projectId}:${digest}`;

export function rememberWorkLines(projectId: string, digest: string, lines: readonly string[]) {
  const key = keyOf(projectId, digest);
  seen.delete(key);
  seen.set(key, lines);
  for (const old of seen.keys()) {
    if (seen.size <= KEEP) break;
    seen.delete(old);
  }
}

/** The lines the work held when it had `digest`, or null where this process never composed it. */
export function workLinesAt(projectId: string, digest: string): readonly string[] | null {
  return seen.get(keyOf(projectId, digest)) ?? null;
}

/** Test seam: forget everything. */
export function forgetWorkLines() {
  seen.clear();
}
