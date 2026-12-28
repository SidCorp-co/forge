import { say, sayEn } from '@forge/contracts/said';
import { waitingOn } from '@forge/contracts/standing';
import { describe, expect, it } from 'vitest';
import { replyRefusal } from './reply-rules.js';
import {
  type CarrierStanding,
  carriersPhrase,
  feedbackStandingOf,
  type PhaseFacts,
  phaseOf,
  type StandingFacts,
} from './standing.js';
import { type RoutedIssueFacts, shippedFailingOf, specOnlyCarriers } from './standing-carrier.js';
import type { RequirementOwed } from './standing-requirement.js';

/** When the times read: a master serves, so no wait here reads stuck by the master alone. */
const AT = {
  since: new Date('2026-10-01T00:00:00Z'),
  master: 'serves' as const,
  now: new Date('2026-10-02T00:00:00Z'),
};
const NO_STANDING_FACTS = { masterTriages: false, carrierRelease: null };

const routedTo = (...statuses: string[]): PhaseFacts => ({
  status: 'triaged',
  route: 'issue',
  routedIssues: statuses.map((status) => ({ status, unreleased: false })),
  suggestion: null,
  routedRequirement: null,
  rootPhase: null,
});

const reader = {
  isReporter: false,
  canTriage: false,
  canRoute: false,
  routeAsks: 'feedback.approve' as const,
  canApproveRelease: false,
  canWrite: false,
  canAdmin: false,
};

// ISS-1332: adminhub-api FB-78 read resolved, chip done, while REQ-25 stood accepted and its issues
// ISS-245 and ISS-246 sat unreleased in 0.28.0: an accept, by checklist or by decision, read as
// shipped. Planted red by reading an accepted requirement as resolving whatever its issues hold.
describe('a requirement route resolves only once what delivers it shipped (ISS-1332)', () => {
  const routedToRequirement = (status: string, ...issues: RoutedIssueFacts[]): PhaseFacts => ({
    ...routedTo(),
    route: 'new_requirement',
    routedIssues: [],
    routedRequirement: { status, issues },
  });
  const issue = (status: string, unreleased = false): RoutedIssueFacts => ({
    key: 'ISS-245',
    status,
    unreleased,
  });

  it('reads planned once its requirement is accepted while its issue is unreleased', () => {
    expect(phaseOf(routedToRequirement('agreed', issue('awaiting_release')))).toBe('planned');
    expect(phaseOf(routedToRequirement('accepted', issue('awaiting_release')))).toBe('planned');
    expect(phaseOf(routedToRequirement('accepted', issue('closed', true)))).toBe('planned');
    expect(phaseOf(routedToRequirement('delivered', issue('closed'), issue('in_progress')))).toBe(
      'planned',
    );
  });

  it('reads resolved once that issue is closed and released, delivered or accepted alike', () => {
    expect(phaseOf(routedToRequirement('accepted', issue('closed')))).toBe('resolved');
    expect(phaseOf(routedToRequirement('delivered', issue('closed'), issue('dropped')))).toBe(
      'resolved',
    );
  });

  it('stays planned while agreed or in delivery, its issues shipped or not, and re-triages a dropped one', () => {
    expect(phaseOf(routedToRequirement('agreed'))).toBe('planned');
    expect(phaseOf(routedToRequirement('in_delivery', issue('closed')))).toBe('planned');
    expect(phaseOf(routedToRequirement('dropped', issue('closed')))).toBe('triaged');
  });

  it('reads triaged, owed a triage again, once accepted with no live issue to ship it', () => {
    expect(phaseOf(routedToRequirement('accepted'))).toBe('triaged');
    expect(phaseOf(routedToRequirement('accepted', issue('dropped')))).toBe('triaged');
    expect(phaseOf(routedToRequirement('delivered'))).toBe('triaged');
  });

  const REQ_25 = { key: 'REQ-25', status: 'accepted', byDecision: false };
  const standingOf = (
    phase: 'planned' | 'triaged',
    requirement: RequirementOwed,
    extra: Partial<StandingFacts> = {},
  ) =>
    feedbackStandingOf(
      phase,
      'new_requirement',
      ['REQ-25'],
      'R',
      reader,
      null,
      { ...NO_STANDING_FACTS, requirement, ...extra },
      AT,
    );

  it('names the issues it waits on to ship, never the requirement already accepted', () => {
    const s = standingOf('planned', { ...REQ_25, owed: ['ISS-245', 'ISS-246'] });
    expect(s.chip).toBe('planned');
    expect(s.waitingOn).toMatchObject({ kind: 'issue', who: 'ISS-245 and ISS-246', act: 'ship' });
    expect(s.waitingOn.rule).toBe('planned: REQ-25 stands accepted; ISS-245 and ISS-246 carry it');
  });

  it('names the release its issues wait at, as an issue route names it', () => {
    const w = standingOf(
      'planned',
      { ...REQ_25, owed: ['ISS-245', 'ISS-246'] },
      { carrierRelease: 'approval', carrierVersion: '0.28.0', releaseHolders: ['Ada'] },
    ).waitingOn;
    expect(w).toMatchObject({ kind: 'person', who: 'Ada', ref: '0.28.0' });
    expect(w.act).toBe('Approve release 0.28.0');
  });

  it('says an accept by decision with nothing to ship as accepted, not shipped, for a triager to reroute', () => {
    const s = standingOf('triaged', { ...REQ_25, byDecision: true, owed: [] });
    expect(s.chip).toBe('new');
    expect(s.waitingOn.act).toBe('triage it again');
    expect(s.waitingOn.rule).toBe(
      'triaged: REQ-25 accepted by decision, nothing shipped; triage it again',
    );
    const phase = phaseOf(routedToRequirement('accepted'));
    const refused = replyRefusal(
      'FB-78',
      { status: 'triaged', route: 'new_requirement', phase },
      null,
      'still broken',
    );
    expect(refused?.detail).not.toContain('Its fix shipped');
  });
});

// FB-629: agenfold's revision-routed items read planned for ever once their requirement was marked
// delivered and then accepted by decision, which `deliveredAmong` leaves out
describe('a revision route resolves once its requirement is accepted, by decision too', () => {
  const routedToRevision = (
    status: 'accepted' | 'proposed' | 'rejected',
    revisionLive: boolean,
    delivered: boolean,
    requirementAccepted: boolean,
  ): PhaseFacts => ({
    ...routedTo(),
    route: 'revision',
    routedIssues: [],
    suggestion: { status, revisionLive, delivered, requirementAccepted },
  });

  it('resolves on a live revision of an accepted requirement whether or not its accept waived proof', () => {
    expect(phaseOf(routedToRevision('accepted', true, false, true))).toBe('resolved');
    expect(phaseOf(routedToRevision('accepted', true, true, false))).toBe('resolved');
  });

  it('stays planned until the requirement is delivered or accepted, or while the revision is not live', () => {
    expect(phaseOf(routedToRevision('accepted', true, false, false))).toBe('planned');
    expect(phaseOf(routedToRevision('accepted', false, false, true))).toBe('planned');
    expect(phaseOf(routedToRevision('proposed', false, false, false))).toBe('planned');
    expect(phaseOf(routedToRevision('rejected', false, false, false))).toBe('triaged');
  });
});

describe('an issue route carried by several issues reads every one of them (ISS-265)', () => {
  it('is planned while any carrier that is not dropped is still open', () => {
    expect(phaseOf(routedTo('closed', 'in_progress', 'closed'))).toBe('planned');
    expect(phaseOf(routedTo('closed', 'awaiting_release'))).toBe('planned');
  });

  it('is resolved once every carrier that is not dropped is closed', () => {
    expect(phaseOf(routedTo('closed', 'closed', 'closed'))).toBe('resolved');
    expect(phaseOf(routedTo('closed', 'dropped', 'closed'))).toBe('resolved');
  });

  it('reads triaged only when every carrier was dropped, so a person routes it anew', () => {
    expect(phaseOf(routedTo('dropped', 'dropped'))).toBe('triaged');
    expect(phaseOf(routedTo('dropped', 'open'))).toBe('planned');
  });

  it('reads one carrier as before: closed resolves, dropped re-triages, anything else plans', () => {
    expect(phaseOf(routedTo('closed'))).toBe('resolved');
    expect(phaseOf(routedTo('dropped'))).toBe('triaged');
    expect(phaseOf(routedTo('open'))).toBe('planned');
  });

  it('reads an issue route naming no carrier as triaged, never as planned', () => {
    expect(phaseOf(routedTo())).toBe('triaged');
  });
});

describe('a carrier its holder closed met in scope resolves the item only once a release holds it (ISS-1062)', () => {
  const closedUnreleased = (...others: string[]): PhaseFacts => ({
    ...routedTo(...others),
    routedIssues: [
      { status: 'closed', unreleased: true },
      ...others.map((status) => ({ status, unreleased: false })),
    ],
  });

  it('stays planned while a closed carrier waits for its release', () => {
    expect(phaseOf(closedUnreleased())).toBe('planned');
    expect(phaseOf(closedUnreleased('closed'))).toBe('planned');
    expect(phaseOf(closedUnreleased('dropped'))).toBe('planned');
  });

  it('resolves once every closed carrier is released, as before', () => {
    expect(phaseOf(routedTo('closed', 'closed'))).toBe('resolved');
  });

  it('still re-triages on a draft carrier, whatever the closed ones wait for', () => {
    expect(phaseOf(closedUnreleased('draft'))).toBe('triaged');
  });
});

// ISS-1159: sid-desk FB-9 read resolved, and was verified by ship, on 0.20.0, which shipped its
// carrier ISS-18 with c2's latest verdict `fail`. Planted red by reading every closed, released
// carrier as resolving whatever its verdicts say.
describe('a carrier shipped with a failing criterion resolves nothing, and names it (ISS-1159)', () => {
  const shippedWith = (failing: number[], ...others: string[]): PhaseFacts => ({
    ...routedTo(...others),
    routedIssues: [
      { key: 'ISS-18', status: 'closed', unreleased: false, failing },
      ...others.map((status) => ({ status, unreleased: false })),
    ],
  });

  it('stays planned while a shipped carrier fails a criterion, naming issue and criterion', () => {
    expect(phaseOf(shippedWith([2]))).toBe('planned');
    expect(phaseOf(shippedWith([2], 'closed'))).toBe('planned');
    expect(shippedFailingOf(shippedWith([2, 4]))).toEqual(['ISS-18 c2', 'ISS-18 c4']);
  });

  it('resolves once no shipped carrier fails, as before', () => {
    expect(phaseOf(shippedWith([]))).toBe('resolved');
    expect(phaseOf(shippedWith([], 'closed'))).toBe('resolved');
    expect(shippedFailingOf(shippedWith([]))).toEqual([]);
  });

  it('reads a failing criterion on a carrier still owed as planned, without naming it shipped', () => {
    const open: PhaseFacts = {
      ...routedTo(),
      routedIssues: [{ key: 'ISS-18', status: 'in_progress', unreleased: false, failing: [2] }],
    };
    expect(phaseOf(open)).toBe('planned');
    expect(shippedFailingOf(open)).toEqual([]);
  });

  it('waits on the release that ships it passing, naming the failing criterion', () => {
    const w = feedbackStandingOf(
      'planned',
      'issue',
      [],
      'R',
      reader,
      null,
      { ...NO_STANDING_FACTS, shippedFailing: ['ISS-18 c2'] },
      AT,
    ).waitingOn;
    expect(w).toMatchObject({ kind: 'issue', who: 'ISS-18 c2', ref: 'ISS-18' });
    expect(w.rule).toBe('planned: ISS-18 c2 failed when shipped; a release passing it resolves it');
  });
});

describe('a planned item waits on every carrier still owed, each named', () => {
  it('names each key in one phrase', () => {
    const phrase = (keys: string[]) => {
      const said = carriersPhrase(keys);
      return said ? sayEn(said) : null;
    };
    expect(phrase([])).toBeNull();
    expect(phrase(['ISS-1'])).toBe('ISS-1');
    expect(phrase(['ISS-1', 'ISS-2'])).toBe('ISS-1 and ISS-2');
    expect(phrase(['ISS-1', 'ISS-2', 'ISS-3'])).toBe('ISS-1, ISS-2 and ISS-3');
    expect(carriersPhrase(['ISS-1', 'ISS-2'])).toEqual({
      key: 'standing.keysAnd',
      vars: { keys: 'ISS-1', last: 'ISS-2' },
    });
  });

  // REQ-48 BC-9: before the release leg, the item reads its carrier's own wait, never "ship"
  it('waits on what its first carrier waits on, naming it, before every carrier is at the gate', () => {
    const carrier: CarrierStanding = {
      key: 'ISS-4',
      title: 'Exports keep their filters',
      waitingOn: waitingOn('master', {
        who: say('standing.who.master'),
        act: say('issues.standing.act.rerun'),
        rule: say('issues.rule.reopen'),
      }),
      since: AT.since,
      stuck: null,
    };
    const w = feedbackStandingOf(
      'planned',
      'issue',
      ['ISS-4', 'ISS-7'],
      'R',
      reader,
      null,
      { ...NO_STANDING_FACTS, carrier },
      AT,
    ).waitingOn;
    expect(w).toMatchObject({
      kind: 'agent',
      who: 'Master',
      ref: 'ISS-4',
    });
    // the carrier by its title, its key the wait's ref (ISS-1184)
    expect(w.act).toBe('re-run after reopen on “Exports keep their filters”');
    expect(w.rule).toContain('ISS-4 carries it and waits because');
  });

  it('names every carrier at the release gate in the act a writer owes', () => {
    const w = feedbackStandingOf(
      'planned',
      'issue',
      ['ISS-4', 'ISS-7'],
      'R',
      reader,
      null,
      {
        masterTriages: false,
        carrierRelease: 'manual',
        releaseHolders: ['Ada'],
        releaseCut: {
          by: 'person',
          because: 'policy',
          why: 'this project is strict (gates.profile)',
        },
      },
      AT,
    ).waitingOn;
    expect(w.act).toBe('cut the release that carries ISS-4 and ISS-7');
    expect(w.rule).toContain('ISS-4 and ISS-7 wait for a release');
  });
});

// ISS-687 round 4 (judge run d47d6de0 at dev.489): FB-147's row on the Feedback list read "ISS-582 is
// parked awaiting orchestrator and QA's answer", a steward note written while ISS-582 named the people
// owing its answer, still drawn because FB-147's own standing read the same before and after round 2
// turned that wait into kind `answer`. A carrier waiting on an answer is said in the item's own words,
// naming nobody who owes it, on a basis of its own, so the old note reads stale and is drawn nowhere.
// Planted red by saying the answer carrier with the person carrier's act and rule.
describe('a feedback item whose carrier waits on an answer names no role (ISS-687 round 4)', () => {
  const parkedOn = (kind: 'answer' | 'person', who: string): CarrierStanding => ({
    key: 'ISS-582',
    title: 'Sync the price list',
    waitingOn: waitingOn(kind, {
      who:
        kind === 'answer'
          ? say('issues.standing.who.answer')
          : say('standing.who.named', { name: who }),
      act: kind === 'answer' ? say('standing.act.none') : say('issues.standing.act.moveOn'),
      rule: say('issues.rule.needsInfo'),
    }),
    since: AT.since,
    stuck: null,
  });
  const standingOf = (carrier: CarrierStanding) =>
    feedbackStandingOf(
      'planned',
      'issue',
      ['ISS-582'],
      'R',
      reader,
      null,
      { ...NO_STANDING_FACTS, carrier },
      AT,
    );

  it('says what waits, the answer asked in Needs you, naming nobody who owes it', () => {
    const w = standingOf(parkedOn('answer', '')).waitingOn;
    expect(w.act).toBe('move ISS-582 on once answered');
    expect(w.rule).toBe('ISS-582 carries it and waits on an answer asked in Needs you');
    expect(`${w.who} ${w.act} ${w.rule}`).not.toMatch(/orchestrator|\bqa\b|owe/i);
  });

  it('stands on another basis than the same carrier parked on named people, so a note written then is stale', () => {
    const answer = standingOf(parkedOn('answer', ''));
    const person = standingOf(parkedOn('person', 'orchestrator, qa'));
    expect(answer.times.basis).toBeTruthy();
    expect(answer.times.basis).not.toBe(person.times.basis);
  });
});

// ISS-1453: an item a person verified keeps its verdict, but once its carrier reopened it may not
// read "nothing is owed". Planted red by dropping the verified case's reopened-carrier branch.
describe('a verified item reads a carrier that reopened (ISS-1453)', () => {
  const verified = (reopenedCarriers: readonly string[]) =>
    feedbackStandingOf(
      'verified',
      'issue',
      [],
      'R',
      reader,
      null,
      { ...NO_STANDING_FACTS, reopenedCarriers },
      AT,
    );

  it('names the reopened carrier and is not Done', () => {
    const s = verified(['ISS-372']);
    expect(s.waitingOn).toMatchObject({ kind: 'issue', who: 'ISS-372', ref: 'ISS-372' });
    expect(s.waitingOn.rule).toBe('verified: ISS-372 reopened since; the verdict stands');
    expect(s.attentionGroup).not.toBe('done');
    expect(s.chip).toBe('planned');
  });

  it('reads nothing owed, and Done, where no carrier reopened', () => {
    const s = verified([]);
    expect(s.waitingOn.kind).toBe('none');
    expect(s.waitingOn.rule).toBe('verified: nothing is owed');
    expect(s.chip).toBe('done');
  });
});

// ISS-1818: sid-growth FB-54 (Workbench rebuild) read verified, nothing owed, from 2026-12-10 with only
// the spec ISS-103 linked; the build rounds ISS-105/108/109 were never linked. Planted red by reading a
// closed spec as a delivery, as the item did.
describe('a request delivered only by a spec or plan issue is not delivered (ISS-1818)', () => {
  const carriers = (...c: Array<[status: string, spec: boolean]>): PhaseFacts => ({
    ...routedTo(),
    routedIssues: c.map(([status, spec], n) => ({
      key: `ISS-${103 + n}`,
      status,
      spec,
      unreleased: false,
    })),
  });

  it('reads triaged, owed a triage again, where the only carrier is a closed spec (the FB-54 shape)', () => {
    expect(phaseOf(carriers(['closed', true]))).toBe('triaged');
  });

  it('cannot reach resolved, so its verify is refused, whichever spec carriers closed', () => {
    expect(phaseOf(carriers(['closed', true], ['closed', true]))).toBe('triaged');
    expect(phaseOf(carriers(['closed', true], ['dropped', false]))).toBe('triaged');
  });

  it('stays planned while the spec is still being written', () => {
    expect(phaseOf(carriers(['in_progress', true]))).toBe('planned');
  });

  it('resolves once a build round beside the spec shipped, and plans while one is open', () => {
    expect(phaseOf(carriers(['closed', true], ['closed', false]))).toBe('resolved');
    expect(phaseOf(carriers(['closed', true], ['open', false]))).toBe('planned');
    // ISS-2096 c15: one joined round still open holds it planned, however many shipped
    expect(phaseOf(carriers(['closed', true], ['closed', false], ['open', false]))).toBe('planned');
    expect(phaseOf(carriers(['closed', true], ['closed', false], ['closed', false]))).toBe(
      'resolved',
    );
  });

  it('says why it is triaged, naming the spec', () => {
    expect(specOnlyCarriers(carriers(['closed', true]).routedIssues)).toEqual(['ISS-103']);
    expect(specOnlyCarriers(carriers(['closed', true], ['closed', false]).routedIssues)).toEqual(
      [],
    );
  });

  it('reads an issue that names no spec as before', () => {
    expect(phaseOf(routedTo('closed'))).toBe('resolved');
  });
});
