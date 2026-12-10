// What a person reads of where an item stands: one line in plain words, from its status, whose turn
// it is and whether it is a design item, never a hash, a landing or a verdict (ISS-1569). The
// developer's view keeps core's own sentence about whom it waits on; this is the person's.

import type { IssueStanding } from "@forge/contracts/issue-standing";
import type { ProductCopyKey } from "@/lib/i18n/product-copy";
import type { IssueDetail } from "./types";

/**
 * Core flags no design item, so the page reads it from what the item holds: a workflow revision
 * drawn under it, a label that opens with "design", or a title that does.
 */
export function isDesignItem(issue: Pick<IssueDetail, "title" | "labels" | "proposesWorkflows">): boolean {
  return (
    (issue.proposesWorkflows?.length ?? 0) > 0 ||
    (issue.labels ?? []).some((l) => /^design/i.test(l.name)) ||
    /^design\b/i.test(issue.title.trim())
  );
}

/** A design item that waits for release has been drawn and waits for a person to look at it. */
export function readsReadyToReview(status: IssueStanding["state"], design: boolean): boolean {
  return design && status === "awaiting_release";
}

export function stateLineKey(standing: Pick<IssueStanding, "state" | "attentionGroup" | "waitingOn">, design: boolean, hasFiles: boolean, failing = false): ProductCopyKey {
  const { state, attentionGroup: group, waitingOn } = standing;
  if (state === "dropped") return "issues.stateLine.dropped";
  if (group === "done" || state === "closed") return "issues.stateLine.done";
  if (waitingOn.kind === "person" || waitingOn.kind === "answer") return "issues.stateLine.answer";
  if (group === "stuck") return "issues.stateLine.stuck";
  if (state === "awaiting_release") {
    if (design) return hasFiles ? "issues.stateLine.reviewFiles" : "issues.stateLine.review";
    // a build whose latest verdicts fail is never read as waiting for release alone
    return failing ? "issues.stateLine.builtFailing" : "issues.stateLine.built";
  }
  if (group === "paused" || state === "draft" || state === "on_hold") return "issues.stateLine.paused";
  if (group === "queued" || state === "open" || state === "approved" || state === "reopen") return "issues.stateLine.queued";
  return "issues.stateLine.moving";
}
