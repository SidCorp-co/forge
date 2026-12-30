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

/** A write by the agents' requirement tool (`mcp/requirements-tool.ts`). */
export type RequirementWriteAct =
  | 'create'
  | 'revise'
  | 'propose'
  | 'withdraw'
  | 'link_design'
  | 'unlink_design'
  | 'trace_criterion';

/** What one write changed, as the answer names it beside the act and the requirement's head. */
export type RequirementWriteChange =
  | { revision: number }
  | { workflow: string }
  | { criterion: string };

function revisionChanged(r: RequirementDetail, n: number) {
  const rev = r.revisions.find((x) => x.revision === n);
  if (!rev) return { revision: n };
  const spec = rev.specChanges;
  const fields = Object.fromEntries(
    (['title', 'goal', 'kind', 'personas', 'scopeIn', 'scopeOut'] as const).flatMap((k) =>
      spec[k] === null ? [] : [[k, spec[k]]],
    ),
  );
  return {
    revision: n,
    state: rev.state,
    against: rev.baseRevision,
    criteria: rev.criteriaChanges
      ? {
          added: rev.criteriaChanges.added,
          changed: rev.criteriaChanges.changed,
          removed: rev.criteriaChanges.removed,
        }
      : { added: rev.criteria.map((c) => c.code), changed: [], removed: [] },
    ...(Object.keys(fields).length > 0 ? { spec: fields } : {}),
  };
}

/**
 * What a requirement write answers (ISS-87 c4): the act, the requirement's head, and what the act
 * changed — the revision it wrote or moved, against its base; the design it linked or unlinked; the
 * criterion it traced. The whole requirement is read with `get`.
 */
export function requirementWriteAnswerOf(
  r: RequirementDetail,
  act: RequirementWriteAct,
  change: RequirementWriteChange,
  created: boolean,
) {
  const changed =
    'revision' in change
      ? revisionChanged(r, change.revision)
      : 'workflow' in change
        ? {
            workflow: change.workflow,
            linked: r.workflows.some((w) => w.workflowId === change.workflow),
          }
        : {
            criterion: change.criterion,
            trace: r.traces.find((t) => t.code === change.criterion) ?? null,
          };
  return {
    act,
    ...(created ? { created: true } : {}),
    requirement: requirementSummaryOf(r),
    changed,
  };
}
