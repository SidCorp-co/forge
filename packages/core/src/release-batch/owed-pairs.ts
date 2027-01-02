// Each issue a record is owed for, named beside the one release that holds its own landing (ISS-2276 c7):
// a union of versions told on every issue names, for some of them, a release cut before their landing.

export interface OwedPair {
  displayId: string;
  version: string | null;
}

/** `ISS-2287 on 0.4.0-dev.1206; ISS-2431 on 0.4.0-dev.1207`, or null where the details carry none. */
export function owedPairsSaid(owed: unknown): string | null {
  if (!Array.isArray(owed) || owed.length === 0) return null;
  const pairs = (owed as Partial<OwedPair>[]).flatMap((o) =>
    typeof o?.displayId === 'string' && typeof o.version === 'string'
      ? [`${o.displayId} on ${o.version}`]
      : [],
  );
  return pairs.length === 0 ? null : pairs.join('; ');
}

/**
 * One issue of a draft that is wholly residue: the shipped release that holds its own landing, and
 * the close refusal that still holds it there, if one stands. A record on that release is refused
 * while the refusal stands, so the wait names the refusal instead (ISS-2276 c34).
 */
export interface ResidueHeld {
  issueId: string;
  displayId: string;
  version: string;
  /** The code the release's close was refused with, where its hold still stands; null where nothing holds it. */
  refused: string | null;
}

/** `ISS-2276 on 0.4.0-dev.1207 (CLOSE_CRITERION_UNPLACED)`, one per entry. */
export function residueSaid(entries: readonly ResidueHeld[], withRefusal = false): string {
  return entries
    .map((e) =>
      withRefusal && e.refused
        ? `${e.displayId} on ${e.version} (${e.refused})`
        : `${e.displayId} on ${e.version}`,
    )
    .join('; ');
}
