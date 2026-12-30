/** The list's derived facts per item: phase, who it waits on, the carrier's own status. Phases come from `standing.ts:phaseOf`; nothing here stores one. */

import {
  FEEDBACK_VERIFY_WINDOW,
  type FeedbackCarrierView,
  type FeedbackPhase,
  type FeedbackRouteView,
  type FeedbackSummary,
  feedbackKey,
} from '@forge/contracts/feedback';
import { requirementKey } from '@forge/contracts/requirements';
import type { SuggestionStatus } from '@forge/contracts/suggestions';
import { whoOwes } from '@forge/contracts/who-owes';
import { db } from '../db/client.js';
import { inIds } from '../db/raw-sql.js';
import { memoizedPerId } from '../db/read-memo.js';
import { requirements } from '../db/schema-requirements.js';
import { activeIssuePrefix } from '../issues/index.js';
import { userNames } from '../lib/people.js';
import { readOwedPolicy } from '../project-config/index.js';
import {
  acceptanceDecisionsOf,
  deliveredAmong,
  nodesOfDesign,
  requirementHoldsOf,
  runnerBoundIn,
} from '../requirements/index.js';
import { feedbackDependents } from './dependents.js';
import { WITHHELD } from './egress.js';
import { type ForgeOrigins, forgeOriginsOf } from './forge-reads.js';
import {
  providerRowsOf,
  releaseRowsOf,
  rootRowsOf,
  suggestionRowsOf,
  workflowRowsOf,
} from './linked-rows.js';
import {
  carrierEntryOf,
  carrierIssueRows,
  carrierRunOf,
  heldCriteriaOf,
  owedCarriers,
  shippedCarriersOfTriaged,
  unreleasedCarrierKeys,
} from './list-carriers.js';
import { type ReleaseGate, releaseGateOf, shippedCarriersOf } from './list-release.js';
import {
  issueFactsOf,
  requirementFactsIn,
  requirementHeldIn,
  requirementIssuesOf,
  routedRequirementOf,
} from './list-requirement.js';
import { askedOf, carriersOf, type StandingFacts, standingFactsOf } from './list-standing.js';
import type { FeedbackActor, Row } from './read.js';
import { routeIssuesOf } from './relations.js';
import { NONE_UNTOLD, notToldOf, type UntoldAmong, untoldAmong } from './ship-notice.js';
import {
  feedbackStandingOf,
  type PhaseFacts,
  phaseOf,
  revisionStageOf,
  type StandingViewer,
} from './standing.js';
import { reopenedCarriersIn, shippedFailingOf, shippedOwedOf } from './standing-carrier.js';
import { targetView } from './target-view.js';
import { recordCheckOf, verifyHeldOf, verifyWindowDays } from './verify-window.js';
import type { ViewerCan } from './viewer-can.js';

/** Everything the rows point at, loaded once for a page of rows. */
export interface Linked extends StandingFacts, ReleaseGate {
  prefix: string | null;
  issues: Map<
    string,
    {
      key: string;
      title: string;
      status: string;
      /** A spec, plan or design issue (`lib/spec-issue.ts`, ISS-1818). */
      spec: boolean;
      releaseVersion: string | null;
      /** Closed met in scope and no shipped release holds it yet (`closedUnreleasedSql`). */
      unreleased: boolean;
      /** Its live criteria whose latest verdict is `fail`, by number (`list-carriers.ts`, ISS-1159). */
      failing: readonly number[];
      /** Its live criteria whose latest verdict is `skipped`, owed live, by number (ISS-1234). */
      owed: readonly number[];
    }
  >;
  /** The issues each issue-routed item names as its carriers, by item id, oldest issue first. */
  routeIssues: Map<string, string[]>;
  /** The issues linked to each routed requirement, by requirement id, oldest first (ISS-1332). */
  requirementIssues: Map<string, string[]>;
  requirements: Map<string, { key: string; title: string; status: string; byDecision: boolean }>;
  releases: Map<string, string>;
  /** Each workflow's flow, title, and the words its design gives each step, by step id. */
  workflows: Map<
    string,
    { flow: string; title: string | null; steps: ReadonlyMap<string, string | null> }
  >;
  providers: Map<string, string>;
  /** Each mockup an item is about: its MK-n and its name (REQ-49 BC-4). */
  mockups?: Map<string, { key: string; name: string }>;
  suggestions: Map<
    string,
    {
      status: string;
      revisionLive: boolean;
      revisionState: string | null;
      delivered: boolean;
      requirementAccepted: boolean;
      requirement: string | null;
      requirementId: string | null;
      revision: number | null;
    }
  >;
  /** The decision holding each requirement an item waits on now, by requirement id (FB-1756). */
  requirementHolds?: Map<string, { why: string; until: string }>;
  roots: Map<string, Row>;
  names: Map<string, string>;
  /** Whether the one rule gives a new item's triage to the project's master (`who-owes.ts:whoOwes`, ISS-1132). */
  masterTriages: boolean;
  /** Whether a runner is bound to the project, so a master can be placed (FB-434); read only where an item owes a triage. */
  runnerBound: boolean;
  /** Whether the project's master owes a resolved item's confirm (`who-owes.ts:whoOwes`, ISS-1058). */
  masterVerifies: boolean;
  /** The project's verify window in days, read only where a triaged item could read resolved. */
  verifyWindowDays: number;
  /** Whose reporter nothing told among these rows (`ship-notice.ts:untoldAmong`). */
  untold: UntoldAmong;
  /** Where each row reported through the Forge door came from, and which came only from archived projects (`forge-reads.ts:forgeOriginsOf`). */
  origins: ForgeOrigins;
}

const AT_RELEASE_GATE = 'awaiting_release';

const ids = (values: (string | null)[]) => [...new Set(values.filter((v): v is string => !!v))];

/** The MK-n and name of each mockup the rows are about, read through the mockups module's port. */
const mockupsOf = (rows: Row[]) =>
  feedbackDependents().mockupKeysOf(ids(rows.map((r) => r.mockupId)));

/** Each workflow a row targets: its flow, title, and the words its design gives each step. */
const workflowsOf = (rows: readonly { id: string; flow: string; document: unknown }[]) =>
  new Map(
    rows.map((w) => [
      w.id,
      {
        flow: w.flow,
        title: ((w.document as { title?: unknown }).title as string | undefined) ?? null,
        steps: nodesOfDesign(w.document)?.steps ?? new Map<string, string | null>(),
      },
    ]),
  );

/**
 * The originals `rows` name that are not among them. A duplicate's phase is its original's, so their
 * own links are read too, or a duplicate of a shipped item reads planned (FB-188 on dev, 2026-10-23).
 */
async function rootsOf(rows: Row[]): Promise<Row[]> {
  const known = new Set(rows.map((r) => r.id));
  const rootIds = ids(rows.map((r) => r.duplicateOf)).filter((id) => !known.has(id));
  return rootRowsOf(rootIds);
}

/**
 * The requirements `ids` name: every project's asks in a read across projects, one statement
 * (`db/read-memo.ts:memoizedPerId`); each project's feedback list read them on its own (ISS-1070 r8).
 */
async function requirementRowsOf(ids: readonly string[]) {
  const held = await memoizedPerId('feedbackRequirementRow', ids, async (some) => {
    const rows = await db
      .select({
        id: requirements.id,
        seq: requirements.reqSeq,
        title: requirements.title,
        status: requirements.status,
      })
      .from(requirements)
      .where(inIds(requirements.id, some));
    return new Map(rows.map((r) => [r.id, r]));
  });
  return [...held.values()];
}

export async function linkedOf(projectId: string, rows: Row[]): Promise<Linked> {
  const allRows = [...rows, ...(await rootsOf(rows))];
  // the reporters' names are asked as soon as the rows are known, at the one step every project's
  // list reaches together, not after its links, which some projects' read a step or two later than
  // others' and so read the names again (ISS-1070 r21)
  const [routeIssues, names, requirementIssues] = await Promise.all([
    routeIssuesOf(allRows),
    userNames(allRows.map((r) => r.reportedBy)),
    requirementIssuesOf(ids(allRows.map((r) => r.routedRequirementId))),
  ]);
  // a requirement route's issues are read with the carriers, in the same statement (ISS-1332)
  const issueIds = ids([
    ...rows.map((r) => r.issueId),
    ...[...routeIssues.values(), ...requirementIssues.values()].flat(),
  ]);
  const reqIds = ids([
    ...rows.map((r) => r.requirementId),
    ...allRows.map((r) => r.routedRequirementId),
  ]);
  const releaseIds = ids(rows.map((r) => r.releaseRunId));
  const workflowIds = ids(rows.map((r) => r.workflowId));
  const suggestionIds = ids(allRows.map((r) => r.routedSuggestionId));
  const [prefix, issueRows, reqRows, releaseRows, workflowRows, suggestionRows] = await Promise.all(
    [
      activeIssuePrefix(projectId),
      carrierIssueRows(issueIds),
      requirementRowsOf(reqIds),
      releaseRowsOf(releaseIds),
      workflowRowsOf(workflowIds),
      suggestionRowsOf(suggestionIds),
    ],
  );
  const providerIds = ids(rows.map((r) => r.contractProviderProjectId));
  const providerRows = await providerRowsOf(providerIds);
  const [delivered, decided, requirementHolds] = await Promise.all([
    deliveredAmong(projectId, ids(suggestionRows.map((s) => s.requirementId))),
    acceptanceDecisionsOf(reqRows.map((r) => r.id)),
    requirementHoldsOf(ids([...reqIds, ...suggestionRows.map((s) => s.requirementId)]), new Date()),
  ]);
  // an original read only as a root has its own standing read too: its duplicate reads it
  const carrying = new Set([...routeIssues.values()].flat());
  const gated = new Set([...carrying, ...[...requirementIssues.values()].flat()]);
  // a carrier closed met in scope waits for the release as one at the gate does
  const atGate = issueRows.filter(
    (i) => (i.status === AT_RELEASE_GATE || i.unreleased) && gated.has(i.id),
  );
  const owedPolicy = readOwedPolicy(projectId);
  const owesTriage = allRows.some((r) => r.status === 'new' || r.status === 'reopened');
  const [gate, windowDays, origins, standing, shippedReleases, policy, runnerBound, held] =
    await Promise.all([
      releaseGateOf(projectId, atGate, owedPolicy),
      allRows.some((r) => r.status === 'triaged') ? verifyWindowDays(projectId) : 0,
      forgeOriginsOf(rows.map((r) => r.id)),
      standingFactsOf(projectId, allRows, issueRows, carrying),
      shippedCarriersOf(
        projectId,
        issueRows.filter((i) => carrying.has(i.id) && !i.releaseVersion).map((i) => i.id),
      ),
      owedPolicy,
      owesTriage ? runnerBoundIn(projectId) : true,
      heldCriteriaOf(shippedCarriersOfTriaged(allRows, routeIssues, issueRows)),
    ]);
  const linked: Linked = {
    untold: NONE_UNTOLD,
    origins,
    ...standing,
    ...gate,
    verifyWindowDays: windowDays || FEEDBACK_VERIFY_WINDOW.defaultDays,
    masterTriages: whoOwes('feedback.triage', policy).by === 'master',
    runnerBound,
    masterVerifies: whoOwes('feedback.verify', policy).by === 'master',
    prefix,
    providers: new Map(providerRows.map((p) => [p.id, p.slug])),
    mockups: await mockupsOf(rows),
    issues: new Map(issueRows.map((i) => [i.id, carrierEntryOf(i, prefix, shippedReleases, held)])),
    routeIssues,
    requirementIssues,
    requirements: new Map(
      reqRows.map((r) => [
        r.id,
        {
          key: requirementKey(r.seq),
          title: r.title,
          status: r.status,
          byDecision: decided.has(r.id),
        },
      ]),
    ),
    releases: new Map(releaseRows.map((r) => [r.id, r.version ?? r.id])),
    workflows: workflowsOf(workflowRows),
    suggestions: new Map(
      suggestionRows.map((s) => [
        s.id,
        {
          status: s.status,
          revisionLive: s.revisionState === 'current' || s.revisionState === 'superseded',
          revisionState: s.revisionState,
          delivered: s.requirementId !== null && delivered.has(s.requirementId),
          requirementAccepted: s.requirementStatus === 'accepted',
          requirement: s.requirementSeq === null ? null : requirementKey(s.requirementSeq),
          requirementId: s.requirementId,
          revision: s.revision,
        },
      ]),
    ),
    roots: new Map(allRows.map((r) => [r.id, r])),
    names,
    requirementHolds,
  };
  const shipped = allRows.flatMap((r) => {
    const phase = r.route === 'issue' ? phaseIn(r, linked) : null;
    return phase === 'resolved' || phase === 'verified'
      ? [{ id: r.id, route: r.route, phase, reporterAgency: r.reporterAgency }]
      : [];
  });
  return { ...linked, untold: await untoldAmong(projectId, shipped) };
}

/** Every issue an issue-routed item names, by key with its own status; none for another route. */
function routeIssueViews(
  r: Row,
  l: Linked,
): (FeedbackCarrierView & { key: string; status: string })[] {
  return (l.routeIssues.get(r.id) ?? []).map((id) => {
    const issue = l.issues.get(id);
    if (!issue) {
      throw new Error(
        `${feedbackKey(r.fbSeq)} is carried by issue ${id}, which the carriers' read did not load`,
      );
    }
    return {
      key: issue.key,
      status: issue.status,
      ...(issue.releaseVersion ? { release: issue.releaseVersion } : {}),
    };
  });
}

function phaseFacts(r: Row, l: Linked, rootPhase: FeedbackPhase | null): PhaseFacts {
  const s = r.routedSuggestionId ? l.suggestions.get(r.routedSuggestionId) : undefined;
  return {
    status: r.status,
    route: r.route,
    routedIssues: issueFactsOf(l.routeIssues.get(r.id) ?? [], l),
    suggestion: s
      ? {
          status: s.status as SuggestionStatus,
          revisionLive: s.revisionLive,
          delivered: s.delivered,
          requirementAccepted: s.requirementAccepted,
        }
      : null,
    routedRequirement: routedRequirementOf(r.routedRequirementId, l),
    rootPhase,
  };
}

export function phaseIn(r: Row, l: Linked): FeedbackPhase {
  return phaseOf(factsIn(r, l));
}

export function factsIn(r: Row, l: Linked): PhaseFacts {
  const root = r.duplicateOf ? l.roots.get(r.duplicateOf) : undefined;
  const rootPhase = root ? phaseOf(phaseFacts(root, l, null)) : null;
  return phaseFacts(r, l, rootPhase);
}

const one = (carrier: FeedbackCarrierView): FeedbackCarrierView[] => [carrier];

export function routeView(r: Row, l: Linked): FeedbackRouteView | null {
  if (!r.route) return null;
  switch (r.route) {
    case 'issue':
      return { route: r.route, carriers: routeIssueViews(r, l), answer: null };
    case 'new_requirement': {
      const q = l.requirements.get(r.routedRequirementId as string);
      const carriers = one({ key: q?.key ?? null, status: q?.status ?? null });
      return { route: r.route, carriers, answer: null };
    }
    case 'revision': {
      const s = l.suggestions.get(r.routedSuggestionId as string);
      const carriers = one({ key: r.routedSuggestionId, status: s?.status ?? null });
      return { route: r.route, carriers, answer: null };
    }
    case 'duplicate': {
      const root = l.roots.get(r.duplicateOf as string);
      const carriers = one({
        key: root ? feedbackKey(root.fbSeq) : null,
        status: root ? phaseIn(root, l) : null,
      });
      return { route: r.route, carriers, answer: null };
    }
    case 'answer':
      return { route: r.route, carriers: [], answer: r.answer };
  }
}

/** The snooze an item is still parked under: one that has run out reads as no snooze, so it is New again with nothing to clear. */
export function snoozeOf(
  r: Pick<Row, 'snoozedUntil' | 'snoozeReason'>,
  now: Date,
): { until: string; reason: string | null } | null {
  if (!r.snoozedUntil || r.snoozedUntil.getTime() <= now.getTime()) return null;
  return { until: r.snoozedUntil.toISOString(), reason: r.snoozeReason };
}

const SETTLED: readonly FeedbackPhase[] = ['resolved', 'verified', 'declined'];

/**
 * A duplicate of an unsettled original reads the original's own standing as no viewer, so the one
 * act stays on the original's row (K61, dev.299); a settled one asks its own reporter.
 */
function standingIn(r: Row, l: Linked, viewer: StandingViewer, now: Date) {
  const root = r.route === 'duplicate' && r.duplicateOf ? l.roots.get(r.duplicateOf) : undefined;
  if (!root || SETTLED.includes(phaseIn(root, l))) return ownStandingIn(r, l, viewer, now);
  const none = { canTriage: false, canRoute: false, canApproveRelease: false, canWrite: false };
  const asNobody = { ...none, canAdmin: false, routeAsks: viewer.routeAsks, isReporter: false };
  return ownStandingIn(root, l, asNobody, now);
}

function ownStandingIn(r: Row, l: Linked, viewer: StandingViewer, now: Date) {
  const phase = phaseIn(r, l);
  const route = routeView(r, l);
  const reporter = l.names.get(r.reportedBy) ?? 'The reporter';
  const unreleased = unreleasedCarrierKeys(l.routeIssues.get(r.id) ?? [], l.issues);
  const owed = owedCarriers(route, unreleased);
  const carried =
    r.route === 'issue' ? carriersOf(r, l) : { carrier: null, draft: null, specOnly: [] };
  return feedbackStandingOf(
    phase,
    r.route,
    owed.flatMap((c) => (c.key ? [c.key] : [])),
    reporter,
    viewer,
    r.route === 'revision' && r.routedSuggestionId
      ? revisionStageOf(l.suggestions.get(r.routedSuggestionId) ?? null)
      : null,
    {
      masterTriages: l.masterTriages,
      runnerBound: l.runnerBound,
      clarification: askedOf(r.id, phase, carried.draft, l) ?? null,
      masterVerifies: l.masterVerifies,
      snoozedUntil: snoozeOf(r, now)?.until ?? null,
      recordCheckAt: recordCheckOf(r, phase, l.verifyWindowDays)?.toISOString() ?? null,
      recordCanSay: r.violatedCriterionId !== null,
      verifyHeld: verifyHeldOf(r, phase)?.why ?? null,
      carrierRelease:
        phase === 'planned' &&
        r.route === 'issue' &&
        owed.length > 0 &&
        owed.every((c) => c.status === AT_RELEASE_GATE || (c.key !== null && unreleased.has(c.key)))
          ? l.release
          : null,
      releaseHolders: l.releaseHolders,
      releaseCut: l.releaseCut,
      carrierRun: carrierRunOf(l.routeIssues.get(r.id) ?? [], owed, l.issues, l.carryingRuns),
      relayOwed: phase === 'resolved' && l.untold.untold.has(r.id),
      relayHolders: l.untold.relayHolders,
      reporterIsAgent: r.reporterAgency === 'agent',
      carrierVersion:
        owed.find((c) => c.release)?.release ??
        (phase === 'resolved' ? route?.carriers.find((c) => c.release)?.release : null) ??
        null,
      draftCarrier: carried.draft,
      specOnlyCarriers: carried.specOnly,
      carrier: carried.carrier,
      carrierRunning: r.route === 'issue' && owed.some((c) => c.status === 'in_progress'),
      shippedFailing: phase === 'planned' ? shippedFailingOf(factsIn(r, l)) : [],
      shippedOwed: phase === 'resolved' ? shippedOwedOf(factsIn(r, l)) : [],
      reopenedCarriers: reopenedCarriersIn(r, l),
      ...requirementFactsIn(r, l),
      requirementHeld: requirementHeldIn(r, l),
    },
    {
      since: l.decidedAt.get(r.id) ?? r.createdAt,
      master: l.master,
      now,
      settled: phase === 'resolved' || l.origins.fromArchived.has(r.id),
    },
  );
}

export function summaryOf(
  r: Row,
  l: Linked,
  viewer: FeedbackActor,
  withhold: boolean,
  can: ViewerCan,
  now: Date = new Date(),
): FeedbackSummary {
  const phase = phaseIn(r, l);
  const snoozed = snoozeOf(r, now);
  const route = routeView(r, l);
  const reporterName = l.names.get(r.reportedBy) ?? null;
  const standing = standingIn(r, l, { ...can, isReporter: viewer.userId === r.reportedBy }, now);
  return {
    reporterNotTold: notToldOf(r.id, l.untold),
    id: r.id,
    key: feedbackKey(r.fbSeq),
    title: withhold ? `${feedbackKey(r.fbSeq)} (${WITHHELD})` : r.title,
    writtenLang: withhold ? null : r.writtenLang,
    kind: r.kind,
    severity: r.severity,
    status: r.status,
    phase,
    ...standing,
    target: targetView(r, l),
    route: withhold && route?.answer ? { ...route, answer: null } : route,
    reporter: { id: r.reportedBy, name: reporterName, agency: r.reporterAgency },
    origin: l.origins.views.get(r.id) ?? null,
    dueAt: r.dueAt?.toISOString() ?? null,
    snoozed: withhold && snoozed ? { ...snoozed, reason: null } : snoozed,
    redacted: r.redactedAt !== null,
    redactedAt: r.redactedAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

/** The phase of one item as a write reads it, under the write's own transaction where given. */
export async function phaseOfRow(projectId: string, row: Row): Promise<FeedbackPhase> {
  return phaseIn(row, await linkedOf(projectId, [row]));
}
