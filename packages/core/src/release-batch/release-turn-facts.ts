// The facts a release's turn is read from (`release-view.ts:turnOf`), out of one part of a release
// read and the facts the read shares: who owes what, what is in flight, and what its merges wait on.

import { servedThrough } from '@forge/contracts/released-line';
import type { ReleaseAttemptRow } from '../db/schema-release-ledger.js';
import { unmergedSteps } from './change-request-roster.js';
import { irreversibleOf, releaseOwesOf } from './release-owes.js';
import type { Part, Shared } from './release-read-views.js';
import { readReleaseStanding } from './release-standing.js';
import { turnOf } from './release-view.js';
import { laterCarrierOf } from './served-through.js';
import { missingSitesOf } from './site-corrections.js';

function inFlightStage(attempts: readonly ReleaseAttemptRow[]) {
  return [...attempts].reverse().find((a) => a.settledAt === null)?.stage ?? null;
}

export function approvalFacts(p: Part) {
  const latest = p.approvals[0];
  return latest
    ? {
        decision: latest.decision,
        requestedBy: latest.requestedBy,
        reason: latest.reason,
        decidedBy: latest.decidedBy,
      }
    : null;
}

/** What the release's issues do that cannot be undone, as their notes say it. */
export const irreversibleIn = (p: Part, s: Shared): string[] =>
  irreversibleOf(p.issueIds.map((id) => s.facts.issues.get(id)?.releaseNotes));

/** How many carried criteria a release proves of how many, and what its skips name (`unreachedOf`). */
type Weighed = {
  proven: number;
  total: number;
  unreached: readonly string[] | null;
  afterRelease: boolean;
};

/** The roster issues of a change-request release holding no merge mark, by key (ISS-1333). */
const unmarkedIn = (p: Part, s: Shared): string[] =>
  p.mergeSteps
    ? p.issueIds.flatMap((id) => {
        const issue = s.facts.issues.get(id);
        return issue && issue.merged.at === null ? [issue.key] : [];
      })
    : [];

export function shownStateOf(p: Part, s: Shared): Part['state'] {
  if (p.state !== 'landed') return p.state;
  const closed = p.issueIds.every((id) => s.facts.issues.get(id)?.status === 'closed');
  if (!closed) return p.state;
  const served = servedThrough(s.facts.released, p.version) ?? laterCarrierOf(p, s.facts);
  return served ? 'shipped' : p.state;
}

export function turnFor(p: Part, s: Shared, criteria: Weighed) {
  return turnOf({
    state: p.state,
    version: p.version,
    projectId: s.projectId,
    runId: p.runId,
    // only a request not merged yet is a merge owed (ISS-1207), as its own row reads it (ISS-1333);
    // at none the settle's own wait reads
    merges: p.mergeSteps ? unmergedSteps(p.mergeSteps, s.mergeStates).length : null,
    promotion: Boolean((p.runMetadata as { promotion?: unknown } | null | undefined)?.promotion),
    unmarked: unmarkedIn(p, s),
    landedOn: p.landedOn,
    promotedBy: p.landedOn ? (s.promotedBy?.get(p.version) ?? null) : null,
    headHeldBy: p.state === 'draft' ? (s.headHeldBy ?? null) : null,
    residueHeldBy: p.state === 'draft' ? (s.residueHeldBy ?? null) : null,
    missingSites:
      p.state === 'shipped'
        ? [...missingSitesOf(p.runMetadata)].map(([site, c]) => ({ site, waitsOn: c.waitsOn }))
        : [],
    liveOwed: p.state === 'shipped' && criteria.afterRelease ? criteria.total - criteria.proven : 0,
    independentJudge: s.facts.judge === 'independent',
    headHeldLate: p.state === 'draft' && s.headHeldLate === true,
    headHeldRecorded: p.state === 'draft' && s.headHeldRecorded === true,
    released: s.facts.released,
    servedBy: laterCarrierOf(p, s.facts),
    required: s.required,
    approvalEnforced: s.approvalEnforced !== false,
    standing: p.draftHold
      ? { settled: null, hold: p.draftHold.hold, promoted: null }
      : readReleaseStanding(p.runMetadata),
    joinedSinceHold: p.draftHold?.joined ?? [],
    production: s.production === true,
    approval: approvalFacts(p),
    approvers: s.approvers,
    admins: s.admins,
    // a required approval that stands, on the draft or on the cut run, frees what waited on it
    owes: releaseOwesOf(
      s.policy,
      irreversibleIn(p, s),
      p.draftApproval?.decision === 'approved' || approvalFacts(p)?.decision === 'approved',
    ),
    viewer: s.viewer,
    gates: p.gates.filter((g) => g.kind === 'blocker'),
    inFlight: inFlightStage(p.attempts),
    job: p.job ?? null,
    prodConfirm: p.prodConfirm ?? null,
    confirmsProduction: s.confirmsProduction === true,
    testing: s.facts.judgedOn
      ? {
          environment: s.facts.judgedOn,
          judge: s.facts.judge,
          proven: criteria.proven,
          total: criteria.total,
          unreached: criteria.unreached,
          afterRelease: criteria.afterRelease,
        }
      : null,
  });
}
