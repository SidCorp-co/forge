import type { TurnRow } from "./types";

// the running turn's newest prompt, so a session sleeping between turns never shows its lifetime (ISS-2111)
export function turnStartMs(turns: readonly TurnRow[] | undefined, live: boolean, truncated: boolean): number | undefined {
  if (!live || truncated || !turns) return undefined;
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i];
    if (turn?.role === "user") return Date.parse(turn.createdAt);
  }
  return undefined;
}
