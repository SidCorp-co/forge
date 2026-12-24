// The Issues table's ETA cell (REQ-147 criteria 4 and 10): one format, "24 Dec, 23:50" (the year when it
// is not this one), "Overdue by 2 days" once the expected moment has passed on work still unfinished,
// and "No estimate" where nothing valid stands. A finished issue (closed, dropped) carries no estimate
// and never reads overdue.

import { ISSUE_TERMINAL_STATUSES } from "@forge/contracts/issue-machine";
import { partsOf } from "@/lib/i18n/eta-clock-words";
import type { Eta } from "@/features/forecast";
import type { IssueStatus } from "./types";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const DAY_MS = 86_400_000;

export interface EtaWords {
  /** The cell's words; empty for a finished issue. */
  text: string;
  /** The expected moment has passed and the work is not done. */
  overdue: boolean;
  /** The estimate itself, as the cell's tooltip says it, even where the cell reads overdue. */
  was: string | null;
}

/** An expected moment as "24 Dec, 23:50", or "30 Jan 2027, 09:00" in another year, in `timeZone`. */
export function etaDate(iso: string, now: number, timeZone?: string): string {
  const at = partsOf(Date.parse(iso), timeZone);
  const year = partsOf(now, timeZone).y;
  return `${at.d} ${MONTHS[at.m - 1]}${at.y === year ? "" : ` ${at.y}`}, ${at.hh}:${at.mm}`;
}

/** The p50 of a forecast that is still ahead of the work; any other reading of the forecast is no estimate. */
export const expectedAt = (eta: Eta | null): string | null => (eta?.kind === "range" ? eta.p50At : null);

export function etaWords(status: IssueStatus, expected: string | null, now: number, timeZone?: string): EtaWords {
  if ((ISSUE_TERMINAL_STATUSES as readonly string[]).includes(status)) return { text: "", overdue: false, was: null };
  if (!expected || Number.isNaN(Date.parse(expected))) return { text: "No estimate", overdue: false, was: null };
  const was = etaDate(expected, now, timeZone);
  const late = now - Date.parse(expected);
  if (late <= 0) return { text: was, overdue: false, was };
  const days = Math.floor(late / DAY_MS);
  return { text: days >= 1 ? `Overdue by ${days} ${days === 1 ? "day" : "days"}` : "Overdue today", overdue: true, was };
}
