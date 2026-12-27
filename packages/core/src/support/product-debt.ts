// A project's product debt (ISS-1544, REQ-115 BC-2 and BC-5): the work that went on before its product
// phase, counted from the records core holds. Four counts: open feedback and open issues with no
// requirement, the requirements still `draft`, and the designs a landed issue changed after their last
// update (touched, not updated). The share linked is open work with a requirement over
// all open work. The daily run (`reply-bars-daily.ts`) keeps the count as a row of rule `product_debt`;
// the room agent is handed it as owed work (`product-debt-note.ts`) until it is zero. The count is
// named, never a refusal: the fast route stays open and nothing is blocked by it.

/** The room and rule the daily run names the debt under: it belongs to the project, not a chat room. */
export const PRODUCT_DEBT_ROOM = 'product';
export const PRODUCT_DEBT_RULE = 'product_debt';

export interface ProductDebtFacts {
  /** Open work (feedback not yet verified or declined, issues not closed, dropped or archived). */
  feedbackOpen: number;
  feedbackUnlinked: number;
  issuesOpen: number;
  /** Of the open issues, those with no requirement and not marked not user-visible. */
  issuesUnlinked: number;
  /** Requirements in play: still `draft`, and agreed or further on. */
  requirementsDraft: number;
  requirementsAgreed: number;
  /** Designs a landed issue changed after their last update (`product-debt-read.ts:staleTouches`). */
  workflowsNotUpdated: number;
}

export interface ProductDebt extends ProductDebtFacts {
  /** The four debts added: what the room agent owes the project until zero. */
  total: number;
  /** Percent of open work linked to a requirement; 100 where there is no open work. */
  sharePercent: number;
}

export function productDebtOf(f: ProductDebtFacts): ProductDebt {
  const open = f.feedbackOpen + f.issuesOpen;
  const unlinked = f.feedbackUnlinked + f.issuesUnlinked;
  return {
    ...f,
    total: unlinked + f.requirementsDraft + f.workflowsNotUpdated,
    sharePercent: open === 0 ? 100 : Math.round(((open - unlinked) / open) * 100),
  };
}

/** The debt in one line of figures, for the log, the row and the room agent's note. */
export function debtLine(d: ProductDebt): string {
  return `${d.feedbackUnlinked} of ${d.feedbackOpen} open feedback and ${d.issuesUnlinked} of ${d.issuesOpen} open issues have no requirement (${d.sharePercent}% linked), ${d.requirementsDraft} requirements are still draft against ${d.requirementsAgreed} agreed, ${d.workflowsNotUpdated} workflows were touched by an issue and not updated since`;
}

/** The daily breach for a project with debt: its rule named, the figures as the detail. Null at zero. */
export function productDebtBreach(
  d: ProductDebt,
): { room: string; rule: typeof PRODUCT_DEBT_RULE; detail: string } | null {
  if (d.total === 0) return null;
  return {
    room: PRODUCT_DEBT_ROOM,
    rule: PRODUCT_DEBT_RULE,
    detail: `product debt ${d.total}: ${debtLine(d)}; the bar is zero`,
  };
}
