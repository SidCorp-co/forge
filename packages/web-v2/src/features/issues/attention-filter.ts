// The Waiting on and Needs attention filters (REQ-147 BC-1): the values core's search takes
// (`core/src/issues/standing-filter.ts`), read from and written to the URL. An unknown value in a
// saved link is dropped here and said on the page, never read as a broader result.

export const WAITING_ON = ["me", "person", "agent", "running", "issue", "release"] as const;
export type WaitingOn = (typeof WAITING_ON)[number];

export const ATTENTION = ["blocked", "blocking", "stuck", "overdue", "quiet"] as const;
export type Attention = (typeof ATTENTION)[number];

/** The sort that reads needs me, then blocked or stuck, then overdue, then the rest, then priority, then oldest update. */
export const STANDING_SORT = "standing";

function listOf<T extends string>(raw: string | null | undefined, allowed: readonly T[]): { values: T[]; unknown: string[] } {
  const parts = (raw ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  return {
    values: allowed.filter((a) => parts.includes(a)),
    unknown: parts.filter((p) => !(allowed as readonly string[]).includes(p)),
  };
}

export const waitingFromParam = (raw: string | null | undefined) => listOf(raw, WAITING_ON);
export const attentionFromParam = (raw: string | null | undefined) => listOf(raw, ATTENTION);

/** The URL value of a chosen set, in the list's own order; "" is no filter. */
export const paramOfList = <T extends string>(chosen: readonly T[], allowed: readonly T[]): string => allowed.filter((a) => chosen.includes(a)).join(",");

export function toggledIn<T extends string>(chosen: readonly T[], value: T, allowed: readonly T[]): T[] {
  return allowed.filter((a) => (a === value ? !chosen.includes(a) : chosen.includes(a)));
}
