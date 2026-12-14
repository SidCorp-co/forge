/**
 * An issue whose deliverable is a spec, plan or design, never running code (ISS-1818). Its closing says
 * what to build, not that anything was built, so a feedback item it alone carries is not delivered:
 * `feedback/standing-carrier.ts:issuePhaseOf` reads it back to triaged, and `owed-triage.ts` owes its
 * triage again. `issues.category` is free text; these are the words that name such an issue.
 */
export const SPEC_ISSUE_CATEGORIES = ['spec', 'plan', 'design'] as const;

/** Whether `category` names a spec/plan/design issue, read case-blind. */
export function isSpecCategory(category: string | null | undefined): boolean {
  return (
    category != null &&
    (SPEC_ISSUE_CATEGORIES as readonly string[]).includes(category.trim().toLowerCase())
  );
}
