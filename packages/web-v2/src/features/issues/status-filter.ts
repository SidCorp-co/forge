// The Issues page's status filter and its counts (REQ-147 BC-1, BC-2, BC-5). A chip's value is a stored
// status, never a grouping, and its count is the search's own bucket for that status: the bucket is
// counted under every filter the rows are read under except the status one, so a chip's count is the
// number of rows its filter lists. The selection lives in the URL's `status` param: absent is the
// default preset, `all` and `unfinished` the other two, else a comma list of stored statuses.

import { ISSUE_STATUSES, ISSUE_TERMINAL_STATUSES } from "@forge/contracts/issue-machine";
import type { IssueBuckets } from "./api";
import { statusesFromParam } from "./derive";
import type { IssueStatus } from "./types";

/** The status chips, the stored statuses in the machine's order. */
export const STATUS_CHIPS: readonly IssueStatus[] = ISSUE_STATUSES;

const UNFINISHED: readonly IssueStatus[] = ISSUE_STATUSES.filter((s) => !(ISSUE_TERMINAL_STATUSES as readonly string[]).includes(s));

export type StatusPreset = "default" | "unfinished" | "all";

/** What each preset selects; `null` selects every status, so none is sent. */
export const PRESET_STATUSES: Record<StatusPreset, readonly IssueStatus[] | null> = {
  default: UNFINISHED.filter((s) => s !== "draft"),
  unfinished: UNFINISHED,
  all: null,
};

export const PRESET_PARAM: Record<StatusPreset, string> = { default: "", unfinished: "unfinished", all: "all" };

export type StatusSelection = { preset: StatusPreset; statuses: readonly IssueStatus[] | null } | { preset: null; statuses: readonly IssueStatus[] };

/** The selection a `?status=` value stands for. A value naming no stored status is the default, never a guess. */
export function selectionOf(raw: string | null | undefined): StatusSelection {
  if (raw === "all") return { preset: "all", statuses: null };
  if (raw === "unfinished") return { preset: "unfinished", statuses: UNFINISHED };
  const listed = statusesFromParam(raw);
  if (listed) return { preset: null, statuses: listed };
  return { preset: "default", statuses: PRESET_STATUSES.default };
}

/** The param a list of chosen statuses is written as: a preset's own word where the list is that preset, else the list. */
export function paramOf(statuses: readonly IssueStatus[]): string {
  const same = (a: readonly IssueStatus[] | null) => a !== null && a.length === statuses.length && a.every((s) => statuses.includes(s));
  if (same(PRESET_STATUSES.default)) return PRESET_PARAM.default;
  if (same(PRESET_STATUSES.unfinished)) return PRESET_PARAM.unfinished;
  if (statuses.length === 0 || statuses.length === STATUS_CHIPS.length) return PRESET_PARAM.all;
  return STATUS_CHIPS.filter((s) => statuses.includes(s)).join(",");
}

/** One chip toggled: a status joins or leaves what is chosen, and a preset is replaced by the explicit list, never intersected with it. */
export function toggled(selection: StatusSelection, status: IssueStatus): IssueStatus[] {
  const now = selection.statuses ?? STATUS_CHIPS;
  const next = selection.preset === null && now.includes(status) ? now.filter((s) => s !== status) : selection.preset === null ? [...now, status] : [status];
  return STATUS_CHIPS.filter((s) => next.includes(s));
}

/** One count per stored status, and all of them together: every figure the chips print. */
export function statusCounts(buckets: Pick<IssueBuckets, "byStatus"> | undefined): { all: number; by: Record<IssueStatus, number> } | null {
  if (!buckets) return null;
  const by = Object.fromEntries(STATUS_CHIPS.map((s) => [s, buckets.byStatus[s] ?? 0])) as Record<IssueStatus, number>;
  return { all: STATUS_CHIPS.reduce((n, s) => n + by[s], 0), by };
}

/** What a preset holds: the sum of its statuses' counts, the rows its filter lists. */
export const presetCount = (counts: { all: number; by: Record<IssueStatus, number> }, preset: StatusPreset): number =>
  PRESET_STATUSES[preset]?.reduce((n, s) => n + counts.by[s], 0) ?? counts.all;

/** The chips a reader is offered: a status with nothing in it is left out unless it is the one chosen. */
export const visibleChips = (counts: { by: Record<IssueStatus, number> }, chosen: readonly IssueStatus[]): IssueStatus[] =>
  STATUS_CHIPS.filter((s) => counts.by[s] > 0 || chosen.includes(s));
