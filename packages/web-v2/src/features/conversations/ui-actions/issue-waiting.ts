// The Issues page filters by whom an issue waits on with `?waiting=` holding the standing read's
// classes (me, person, agent, issue, release; a comma list is a union), while every other list
// holds the contract's three words (you, agent, running). The assistant speaks the three words
// (REQ-41 BC-5); this is the one place they turn into the page's classes and back, so a filter the
// assistant sets is one the page applies, and the page's own filter is what the chat reads as "Sees".

import type { UiWaitingFilter } from "@forge/contracts/ui-list-filters";

/** Running work is a run (an agent's class) or work waiting on its issues (the issue class). */
const CLASSES: Record<UiWaitingFilter, readonly string[]> = {
  you: ["me"],
  agent: ["agent"],
  running: ["agent", "issue"],
};

/** The `waiting` value the Issues page reads for one of the assistant's words. */
export const issueWaitingParam = (w: UiWaitingFilter): string => CLASSES[w].join(",");

/** The assistant's word for the page's `waiting` value; none where the three words do not name it. */
export function waitingOfIssueParam(raw: string | null | undefined): UiWaitingFilter | undefined {
  const got = (raw ?? "").split(",").map((p) => p.trim()).filter(Boolean);
  return (Object.keys(CLASSES) as UiWaitingFilter[]).find((w) => CLASSES[w].length === got.length && CLASSES[w].every((c) => got.includes(c)));
}
