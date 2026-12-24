
// The Table's view lives in the query string (ISS-436): every filter is read from it on each render,
// so a pinned-view click or Back restores the view without a remount, and each write merges into it
// so the host's `?tab=` survives (ISS-364/331). The search box writes after 300ms of quiet.

import { usePathname } from "@/lib/navigation/router";
import { useEffect, useRef, useState } from "react";
import { useUrlParams } from "@/design";
import { attentionFromParam, STANDING_SORT, waitingFromParam } from "../../attention-filter";
import { selectionOf } from "../../status-filter";
import { ISSUE_PRIORITIES, type IssuePriority, type IssueSort } from "../../types";

const SOURCES: readonly string[] = ["auto", "manual"];
const PRIORITIES: readonly string[] = ISSUE_PRIORITIES;
/** The params Clear all resets; sort and the host's own keys stay. */
const FILTER_PARAMS = ["q", "priority", "createdBy", "assignee", "status", "source", "label", "module", "waiting", "attention", "page"];

/** Needs me, then blocked or stuck, then overdue, then the rest, then priority, then oldest update. */
export const DEFAULT_SORT: IssueSort = STANDING_SORT;

const oneOf = <T extends string>(raw: string | null, values: readonly string[], fallback: T): T => (raw && values.includes(raw) ? (raw as T) : fallback);

/** The list's view as the query string holds it, the setter that merges into it, and the search box. */
export function useIssueListParams(slug: string) {
  const pathname = usePathname() || `/projects/${slug}/issues`;
  const [sp, writeParams] = useUrlParams();
  const search = sp.toString() ? `?${sp.toString()}` : "";
  const q = (sp.get("q") ?? "").trim();
  const priority = oneOf<IssuePriority | "">(sp.get("priority"), PRIORITIES, "") || undefined;
  const createdBy = sp.get("createdBy") ?? "";
  const assignee = sp.get("assignee") ?? "";
  const label = sp.get("label") ?? "";
  const moduleId = sp.get("module") ?? "";
  const selection = selectionOf(sp.get("status"));
  const source = oneOf<"auto" | "manual" | "">(sp.get("source"), SOURCES, "") || undefined;
  const waiting = waitingFromParam(sp.get("waiting"));
  const attention = attentionFromParam(sp.get("attention"));
  // a value a saved link carries that this page no longer takes is said, never read as the whole list
  const unknownFilter = [...waiting.unknown, ...attention.unknown];
  const sort = (sp.get("sort") ?? DEFAULT_SORT) as IssueSort;
  const page = Math.max(1, Number(sp.get("page")) || 1);

  /** Merges `patch` into the query string ("" deletes a key), only while this route is the one showing (ISS-332). */
  const setParams = (patch: Record<string, string>) => {
    if (window.location.pathname.endsWith("/issues")) writeParams(patch);
  };

  // what the box holds; a change to `q` from outside (a pinned view, Back) replaces it
  const [typed, setTyped] = useState(q);
  const [seenQ, setSeenQ] = useState(q);
  if (q !== seenQ) {
    setSeenQ(q);
    if (q !== typed.trim()) setTyped(q);
  }
  const timerRef = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timerRef.current), []);
  const setRawQ = (text: string) => {
    setTyped(text);
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setParams({ q: text.trim(), page: "" }), 300);
  };

  const isFiltered = q !== "" || selection.preset !== "default" || !!source || !!priority || !!createdBy || !!assignee || !!label || !!moduleId || waiting.values.length > 0 || attention.values.length > 0;
  const clearAll = () => setParams(Object.fromEntries(FILTER_PARAMS.map((k) => [k, ""])));

  return { pathname, search, q, selection, waiting: waiting.values, attention: attention.values, unknownFilter, source, priority, createdBy, assignee, label, moduleId, sort, page, setParams, rawQ: typed, setRawQ, isFiltered, clearAll };
}
