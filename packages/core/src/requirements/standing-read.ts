/**
 * Gathers the facts `standing.ts` derives from, for a page of requirements at once; the history a
 * requirement's page reads is `history-read.ts`.
 */

import { projectGate } from '@forge/contracts/gate-profiles';
import { type IssueStatus, PARK_STATUSES } from '@forge/contracts/issue-machine';
import type { IssueStanding } from '@forge/contracts/issue-standing';
import { issueStatusToneOn } from '@forge/contracts/issue-vocabulary';
import { effectiveApprovals, type PersonGate } from '@forge/contracts/person-gates';
import { releaseApprovalRequired } from '@forge/contracts/releases';
import type {
  BcVerdict,
  RequirementStanding,
  RequirementState,
} from '@forge/contracts/requirements';
import { changedSincePlan } from '@forge/contracts/requirements';
import { and, eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import type { issues } from '../db/schema.js';
import {
  type RequirementStatus,
  type RevisionState,
  type requirementBaselines,
  type requirementCriteria,
  type requirementRevisions,
  requirements,
} from '../db/schema-requirements.js';
import { activeIssuePrefix, issueWaitsOf } from '../issues/index.js';
import { peopleOf } from '../lib/people.js';
import { masterServingOf } from '../masters/index.js';
import { readOwedPolicy, readProjectDocument, readVerifiedJudge } from '../project-config/index.js';
import { linkedContractsOf } from './baselines.js';
import { type CriterionClip, clipOf } from './criterion-clip.js';
import { deliveryHoldsOf } from './delivery-check.js';
import { requirementDependents } from './dependents.js';
import { feedbackCountsOf, feedbackLinksOf } from './feedback-links.js';
import { type IssueNaming, issueNamingOf, linkedIssuesOf, namedIssue } from './issue-projects.js';
import { changedTracedOf } from './plan-drift.js';
import { staleContractPinsOf, stalePinsOf } from './rules.js';
import { deriveStanding, TURN_BEFORE_PROOF } from './standing.js';
import { besideFactsOf } from './standing-beside.js';
import type { RequirementViewer } from './standing-draft.js';
import {
  acceptanceDecisionsOf,
  closedAtAsked,
  closedAtOf,
  issueCriteriaOf,
  latestContractPinsOf,
  latestPinsOf,
  replannableOf,
  requirementStatusesOf,
  unapprovedDesignsOf,
} from './standing-facts.js';
import { liveBuildsOf } from './standing-live-build.js';
import {
  baselineRowsOf,
  criteriaRowsOf,
  proposedSuggestionsOf,
  revisionRowsOf,
  runnerBoundIn,
} from './standing-rows.js';
import { awaitsReleaseOnly, type OwnStanding } from './standing-work.js';
import { requirementVerdictsIn } from './verdicts-read.js';

export interface StandingRow {
  id: string;
  projectId: string;
  status: string;
  currentRevision: number | null;
  ownerId: string | null;
  updatedAt: Date;
}

/** Rows a caller already holds for these requirements (the detail does), so they are not read twice. */
export interface StandingPreload {
  revisions: readonly (typeof requirementRevisions.$inferSelect)[];
  criteria: readonly (typeof requirementCriteria.$inferSelect)[];
  linked: readonly Pick<
    typeof issues.$inferSelect,
    | 'requirementId'
    | 'id'
    | 'projectId'
    | 'issSeq'
    | 'title'
    | 'status'
    | 'updatedAt'
    | 'plan'
    | 'plannedRevision'
    | 'releaseBatchRunId'
  >[];
  baselines: readonly (typeof requirementBaselines.$inferSelect)[];
  prefix: string | null;
  gates: DocumentGates;
}

/** What the project document asks of a person: a release approval, and each step's switch (REQ-34 BC-25). */
export interface DocumentGates {
  releaseApproval: boolean;
  approvals: Readonly<Record<PersonGate, boolean>>;
}

const firstBaselineAt = (
  rows: readonly { requirementId: string; revision: number; agreedAt: Date }[],
  id: string,
  revision: number | null,
) =>
  rows.reduce<Date | null>(
    (m, b) =>
      b.requirementId === id && b.revision === revision && (!m || b.agreedAt < m) ? b.agreedAt : m,
    null,
  );

/** A requirement's owner as its standing names them; null where it has none. */
function ownerOf(
  id: string | null,
  people: ReadonlyMap<string, { name: string | null; kind: 'human' | 'agent' }>,
): RequirementStanding['owner'] {
  if (!id) return null;
  return { id, name: people.get(id)?.name ?? null, kind: people.get(id)?.kind ?? 'human' };
}

/** `projectId`'s person gates, from one read of its document: whether a release needs approval, by
 *  the one predicate release reads too, and which steps ask a person. */
export async function documentGatesIn(projectId: string): Promise<DocumentGates> {
  const document = (await readProjectDocument(projectId))?.document;
  return {
    releaseApproval: releaseApprovalRequired(document),
    approvals: effectiveApprovals(document),
  };
}

const by = <T extends { requirementId: string | null }>(list: readonly T[], id: string) =>
  list.filter((x) => x.requirementId === id);

/**
 * {@link by}, each list grouped by requirement on its first ask: a page of requirements reads each
 * list once, not once a row (ISS-1070 r7). One serves one page's lists, which do not change under it.
 */
function groupedBy() {
  const grouped = new Map<readonly object[], Map<string | null, object[]>>();
  return <T extends { requirementId: string | null }>(list: readonly T[], id: string): T[] => {
    let groups = grouped.get(list);
    if (!groups) {
      groups = new Map();
      for (const x of list) {
        const of = groups.get(x.requirementId);
        if (of) of.push(x);
        else groups.set(x.requirementId, [x]);
      }
      grouped.set(list, groups);
    }
    return [...((groups.get(id) as T[] | undefined) ?? [])];
  };
}

/** Where each issue's criteria stand in `list`, by issue id. */
function criteriaIndexOf(list: readonly { issueId: string }[]): Map<string, number[]> {
  const at = new Map<string, number[]>();
  list.forEach((c, i) => {
    const held = at.get(c.issueId);
    if (held) held.push(i);
    else at.set(c.issueId, [i]);
  });
  return at;
}

function criteriaOn<C extends { issueId: string }>(
  byIssue: ReadonlyMap<string, readonly number[]>,
  criteria: readonly C[],
  issueIds: Iterable<string>,
): C[] {
  const at = [...issueIds].flatMap((id) => byIssue.get(id) ?? []).sort((a, b) => a - b);
  return at.map((i) => criteria[i] as C);
}

/**
 * What the turn of a requirement whose issues are worked reads beyond their statuses
 * (`standing-work.ts:workTurn`): each unshipped issue's own standing (its wait, since when, whether it
 * reads stuck), and what follows a landing, read once for the page and only where a requirement's
 * every unshipped issue has landed.
 */
async function workFactsOf(
  projectId: string,
  rows: readonly StandingRow[],
  linked: readonly {
    requirementId: string | null;
    id: string;
    status: string;
    releaseBatchRunId: string | null;
  }[],
  viewer: RequirementViewer | null,
  now: Date,
) {
  const unshipped = linked.filter((i) => i.status !== 'closed' && i.status !== 'dropped');
  const releaseOwed = rows.some((r) =>
    awaitsReleaseOnly(by(linked, r.id).filter((i) => i.status !== 'dropped')),
  );
  // the runs that claim the landed issues are read beside the release, so a requirement whose landed
  // issues one release run carries names that run's act, not the next cut (ISS-1186); only where the
  // issues' own rows name a claiming run, so a page with no claim reads nothing more
  const claimed = unshipped
    .filter((i) => i.status === 'awaiting_release' && i.releaseBatchRunId !== null)
    .map((i) => i.id);
  const [issueWaits, release, claims] = await Promise.all([
    issueWaitsOf(
      projectId,
      unshipped.map((i) => i.id),
      now,
    ),
    releaseOwed ? requirementDependents().releaseLeg(projectId, viewer?.userId ?? null) : null,
    releaseOwed && claimed.length > 0
      ? requirementDependents().releaseClaims(projectId, viewer?.userId ?? null, claimed)
      : null,
  ]);
  return { issueWaits, release, claims };
}

type LinkedIssue = {
  id: string;
  projectId: string;
  issSeq: number;
  title: string;
  status: string;
  updatedAt: Date;
  plan: string | null;
  plannedRevision: number | null;
};

/** One linked issue as the requirement's standing reads it, with its own standing where it is live. */
function standingIssueOf(
  i: LinkedIssue,
  currentRevision: number | null,
  f: {
    naming: IssueNaming;
    releaseApproval: boolean;
    closedAt: ReadonlyMap<string, Date>;
    changedTraced: Map<string, { code: string; revision: number }[]>;
    issueWaits: Awaited<ReturnType<typeof issueWaitsOf>>;
  },
) {
  const own = f.issueWaits.get(i.id)?.standing;
  return {
    id: i.id,
    ...namedIssue(f.naming, i),
    title: i.title,
    status: i.status,
    tone: issueStatusToneOn(i.status as IssueStatus, f.releaseApproval),
    updatedAt: i.updatedAt,
    closedAt: i.status === 'closed' ? (f.closedAt.get(i.id) ?? null) : null,
    changedSincePlan: changedSincePlan({
      ...i,
      currentRevision,
      changedTraced: f.changedTraced.get(i.id) ?? [],
    }),
    plannedRevision: i.plannedRevision,
    parkedOn: PARK_STATUSES.includes(i.status as IssueStatus) ? (own?.waitingOn ?? null) : null,
    own: ownOf(own),
  };
}

/** An issue's own standing as the roll-up reads it; null where it was not read. */
const ownOf = (s: IssueStanding | undefined): OwnStanding | null =>
  s ? { waitingOn: s.waitingOn, since: new Date(s.times.since), stuck: s.times.stuck } : null;

// the live build needs only the issues' criteria and the requirement's own verdicts: it is asked as
// soon as they are read, beside the work and holds, never after the deepest of them (ISS-1070 r17)
function proofOf(
  projectId: string,
  ids: readonly string[],
  linked: readonly { requirementId: string | null; id: string }[],
  asReturned: readonly string[] | undefined,
) {
  const issueIds = linked.map((i) => i.id);
  const criteriaRead = issueCriteriaOf(issueIds, db, asReturned);
  const ownRead = requirementVerdictsIn(projectId, ids);
  const of = groupedBy();
  const buildsRead = Promise.all([criteriaRead, ownRead]).then(([traced, verdicts]) => {
    const byIssue = criteriaIndexOf(traced);
    const tracedOf = (id: string) => of(linked, id).map((i) => i.id);
    const asks = ids.map((id) => ({
      id,
      traced: criteriaOn(byIssue, traced, tracedOf(id)),
      own: of(verdicts, id),
    }));
    return liveBuildsOf(projectId, asks);
  });
  buildsRead.catch(() => undefined);
  return { criteriaRead, ownRead, buildsRead };
}

/** The standing of each requirement in `rows`, keyed by id; all rows belong to `projectId`. */
export async function standingsOf(
  projectId: string,
  rows: readonly StandingRow[],
  viewer: RequirementViewer | null,
  held?: StandingPreload,
  /**
   * Facts the caller read in a statement it sends anyway, absent read here. `asReturned`: issues read as
   * if back from their reopen (ISS-760); `waitsOnly`: a `TURN_BEFORE_PROOF` row reads no proof (ISS-2304).
   */
  known: { runnerBound?: boolean; asReturned?: readonly string[]; waitsOnly?: boolean } = {},
): Promise<Map<string, RequirementStanding>> {
  if (rows.length === 0) return new Map();
  const now = new Date();
  const ids = rows.map((r) => r.id);
  // what is read beside the rows needs only their ids: asked with the first wave, not after it (ISS-1070 r17)
  const besideRead = besideFactsOf(ids);
  // awaited below, where its failure is thrown; never an unhandled rejection meanwhile
  besideRead.catch(() => undefined);
  const [
    revisions,
    criteria,
    linked,
    open,
    prefix,
    pins,
    baselineSeqs,
    gates,
    contracts,
    contractPins,
    unapproved,
    judge,
    runnerBound,
    master,
    owed,
    verdictsRequired,
  ] = await Promise.all([
    held?.revisions ?? revisionRowsOf(ids),
    held?.criteria ?? criteriaRowsOf(ids),
    held?.linked ?? linkedIssuesOf(ids),
    proposedSuggestionsOf(ids),
    held ? held.prefix : activeIssuePrefix(projectId),
    latestPinsOf(ids),
    held?.baselines ?? baselineRowsOf(ids),
    held ? held.gates : documentGatesIn(projectId),
    linkedContractsOf(db, ids),
    latestContractPinsOf(ids),
    unapprovedDesignsOf(ids),
    readVerifiedJudge(projectId),
    known.runnerBound ?? runnerBoundIn(projectId),
    masterServingOf(projectId),
    readOwedPolicy(projectId),
    verdictsRequiredIn(projectId),
  ]);
  const proven = known.waitsOnly ? rows.filter((r) => !TURN_BEFORE_PROOF.has(r.status)) : rows;
  const provenIds = new Set(proven.map((r) => r.id));
  const provenLinked = known.waitsOnly
    ? linked.filter((i) => i.requirementId !== null && provenIds.has(i.requirementId))
    : linked;
  const proof = proofOf(projectId, [...provenIds], provenLinked, known.asReturned);
  const of = groupedBy();
  const [
    people,
    issueCriteria,
    feedbackLinks,
    closedAt,
    changedTraced,
    work,
    own,
    naming,
    holds,
    beside,
  ] = await Promise.all([
    peopleOf([...revisions.map((r) => r.authorId), ...rows.map((r) => r.ownerId)]),
    proof.criteriaRead,
    feedbackLinksOf(projectId, ids),
    closedAtOf(closedAtAsked(proven, provenLinked)),
    changedTracedOf(db, replannableOf(provenLinked)),
    workFactsOf(projectId, proven, provenLinked, viewer, now),
    proof.ownRead,
    issueNamingOf(projectId, prefix, linked),
    deliveryHoldsOf(projectId, rows),
    besideRead,
  ]);
  const { issueWaits, release, claims } = work;
  const feedbackBy = feedbackCountsOf(feedbackLinks);
  const criteriaByIssue = criteriaIndexOf(issueCriteria);
  const builds = await proof.buildsRead;
  const out = new Map<string, RequirementStanding>();
  for (const row of rows) {
    const mine = of(linked, row.id)
      .map((i) =>
        standingIssueOf(i, row.currentRevision, {
          naming,
          releaseApproval: gates.releaseApproval,
          closedAt,
          changedTraced,
          issueWaits,
        }),
      )
      .map((i) => ({ ...i, claimedBy: claims?.byIssue.get(i.id) ?? null }));
    const issueIds = new Set(mine.map((i) => i.id));
    out.set(
      row.id,
      deriveStanding({
        status: row.status as RequirementStatus,
        owner: ownerOf(row.ownerId, people),
        viewer,
        approvals: gates.approvals,
        revisions: of(revisions, row.id).map((r) => ({
          revision: r.revision,
          state: r.state as RevisionState,
          authorId: r.authorId,
          authorName: people.get(r.authorId)?.name ?? null,
          authorKind: people.get(r.authorId)?.kind ?? 'human',
          authorAgency: r.authorAgency,
          returned: r.returnReason !== null,
          createdAt: r.createdAt,
          proposedAt: r.proposedAt,
          decidedAt: r.decidedAt,
        })),
        currentRevision: row.currentRevision,
        criteria: of(criteria, row.id),
        issues: mine,
        issueCriteria: criteriaOn(criteriaByIssue, issueCriteria, issueIds),
        requirementVerdicts: of(own, row.id),
        openSuggestionKinds: of(open, row.id).map((s) => s.kind),
        ...beside(row.id),
        deliveryHold: holds.get(row.id) ?? null,
        liveBuild: builds.get(row.id) ?? null,
        stalePins: stalePinsOf(of(pins, row.id)),
        staleContractPins: staleContractPinsOf(of(contracts, row.id), of(contractPins, row.id)),
        unapprovedDesigns: of(unapproved, row.id).map(({ flow, title, designStatus }) => ({
          flow,
          title,
          designStatus,
        })),
        feedback: feedbackBy.get(row.id) ?? { open: 0, untriaged: [] },
        judge,
        runnerBound,
        agreedAt: firstBaselineAt(baselineSeqs, row.id, row.currentRevision),
        release: awaitsReleaseOnly(mine.filter((i) => i.status !== 'dropped')) ? release : null,
        releaseClaims: claims?.runs ?? null,
        updatedAt: row.updatedAt,
        master,
        owed,
        verdictsRequired,
        now,
      }),
    );
  }
  return out;
}

/** Each of `ids`' state as its own standing reads it, for a reader outside the module. */
export async function requirementStatesOf(
  projectId: string,
  ids: readonly string[],
): Promise<Map<string, RequirementState>> {
  if (ids.length === 0) return new Map();
  const rows = await db
    .select({
      id: requirements.id,
      projectId: requirements.projectId,
      status: requirements.status,
      currentRevision: requirements.currentRevision,
      ownerId: requirements.ownerId,
      updatedAt: requirements.updatedAt,
    })
    .from(requirements)
    .where(and(eq(requirements.projectId, projectId), inArray(requirements.id, [...ids])));
  const standings = await standingsOf(projectId, rows, null);
  return new Map([...standings].map(([id, s]) => [id, s.state]));
}

/**
 * Which of `ids` stand delivered or accepted, a stored status an act moved them to (REQ-74 BC-8). One
 * accepted by decision is left out: what its decision waived is never read as delivered.
 */
export async function deliveredAmong(
  projectId: string,
  ids: readonly string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = (await requirementStatusesOf(ids)).filter((r) => r.projectId === projectId);
  const decided = await acceptanceDecisionsOf(rows.map((r) => r.id));
  return new Set(
    rows
      .filter((r) => r.status === 'delivered' || (r.status === 'accepted' && !decided.has(r.id)))
      .map((r) => r.id),
  );
}

/**
 * One business criterion's coverage as its requirement's standing reads it now: the verdict of the
 * newest judgement on the issue criteria tracing it, checked against what the running build holds,
 * and why where none counts. Null where the requirement or the criterion is not current.
 */
export async function criterionVerdictOf(
  projectId: string,
  requirementId: string,
  code: string,
): Promise<{ verdict: BcVerdict; why: string | null; clip: CriterionClip | null } | null> {
  const rows = await db
    .select({
      id: requirements.id,
      projectId: requirements.projectId,
      status: requirements.status,
      currentRevision: requirements.currentRevision,
      ownerId: requirements.ownerId,
      updatedAt: requirements.updatedAt,
    })
    .from(requirements)
    .where(and(eq(requirements.projectId, projectId), eq(requirements.id, requirementId)));
  const standing = (await standingsOf(projectId, rows, null)).get(requirementId);
  const found = standing?.coverage.find((c) => c.code === code);
  return found ? { verdict: found.verdict, why: found.why, clip: clipOf(found) } : null;
}

/**
 * Whether the project's release asks a criterion's verdict: gate `release_criteria` enforced, read from
 * the project document alone (its switch is `delivery.verdictsRequired`, never the policy), as the
 * release's own checklist reads it (`release-batch/approval-checklist.ts`).
 */
async function verdictsRequiredIn(projectId: string): Promise<boolean> {
  const document = (await readProjectDocument(projectId))?.document;
  return projectGate(document, null, 'release_criteria').mode === 'enforce';
}
