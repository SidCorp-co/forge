// How a case reads on screen: who it waits on in a person's words, and its state's tone.

import type { CaseRole, CaseSummary } from "@forge/contracts/cases";
import type { LegendTone } from "@/design";
import type { useCopy } from "@/lib/i18n/interface-language";

type Copy = ReturnType<typeof useCopy>;

export const waitsOnOwner = (c: Pick<CaseSummary, "state" | "waitingOn">) => c.state === "waiting" && c.waitingOn?.role === "owner";

/** Who a case waits on, in words: "You" for the owner, else the seat's own name. */
export const seatWords = (role: CaseRole, t: Copy) => t(`cases.seat.${role}`);

export function stateWords(c: Pick<CaseSummary, "state" | "waitingOn">, t: Copy): string {
  if (c.state === "resolved") return t("cases.state.resolved");
  if (waitsOnOwner(c)) return t("cases.state.you");
  if (c.state === "waiting" && c.waitingOn) return t("cases.state.on", { seat: seatWords(c.waitingOn.role, t).toLowerCase() });
  return t("cases.state.open");
}

export const stateTone = (c: Pick<CaseSummary, "state" | "waitingOn">): LegendTone => (c.state === "resolved" ? "done" : waitsOnOwner(c) ? "you" : c.state === "waiting" ? "blocked" : "run");
