import type { ReceiverView } from "@/features/sessions";
import type { TurnRow } from "./types";

// the running turn's own start, so a session sleeping between turns never shows its lifetime (ISS-2111)
export function turnStartMs(
  turns: readonly TurnRow[] | undefined,
  live: boolean,
  truncated: boolean,
  receiver?: Pick<ReceiverView, "working" | "lastTurn"> | null,
): number | undefined {
  if (!live) return undefined;
  // a receiver's turns are not prompt rows: its turn log holds when each began
  if (receiver) return receiver.working && receiver.lastTurn ? Date.parse(receiver.lastTurn.at) : undefined;
  if (truncated || !turns) return undefined;
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i];
    if (turn?.role === "user") return Date.parse(turn.createdAt);
  }
  return undefined;
}
