import type { RequirementDetail, RequirementSummaryView } from '@forge/contracts/requirements';
import type { listRequirementsAs } from './read.js';

type ListedRequirement = Awaited<ReturnType<typeof listRequirementsAs>>[number];

export function requirementSummaryOf(row: ListedRequirement): RequirementSummaryView {
  return {
    id: row.id,
    key: row.key,
    title: row.title,
    area: row.area?.name ?? null,
    shortName: row.shortName,
    status: row.status,
    state: row.standing.state,
    currentRevision: row.currentRevision,
    latestRevision: row.latestRevision,
    counts: row.standing.facts,
    waitingOn: row.standing.waitingOn,
    updatedAt: row.updatedAt,
  };
}

export type LinkAct =
  | 'link_issue'
  | 'unlink_issue'
  | 'link_design'
  | 'unlink_design'
  | 'link_contract'
  | 'unlink_contract';

/**
 * What a link or unlink write answers by default: the act, the requirement's head and the three
 * link lists it changes, one line per link. Its revisions, criteria, baselines, history and
 * feedback are read by id with `view=full` (ISS-87), so a confirmation is a few hundred characters
 * and not the 36k a whole requirement reads as.
 */
export function requirementLinkAnswerOf(r: RequirementDetail, act: LinkAct) {
  return {
    act,
    ...requirementSummaryOf(r),
    issues: r.issues.map((i) => ({
      key: i.displayId,
      title: i.title,
      status: i.status,
      plannedRevision: i.plannedRevision,
    })),
    workflows: r.workflows,
    contracts: r.contracts,
  };
}
