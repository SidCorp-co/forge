/**
 * The guards of workflow `requirement-lifecycle` rev 8, as pure functions over what the service
 * read: whether the actor holds requirements.approve, which revision may move where, what an agree pins, and the
 * BC codes a criteria list keeps or takes. Every refusal is named; the service answers it with
 * nothing written.
 */

import { scenarioParses } from '@forge/contracts/criterion-checkable';
import { criterionTitleFault } from '@forge/contracts/criterion-title';
import type { ResolvedGate } from '@forge/contracts/gate-profiles';
import type { ProjectPermission } from '@forge/contracts/permissions';
import type {
  BaselineReadiness,
  RequirementDedupCheck,
  RequirementRefusalCode,
} from '@forge/contracts/requirements';
import { isAgreedStatus, isDeliveringStatus } from '@forge/contracts/requirements';
import { REQUIREMENT_TITLE_MAX } from '@forge/contracts/title-text';
import type { CriterionForm, RequirementStatus, RevisionState } from '../db/schema-requirements.js';
import { gateRefusal } from '../lib/gated.js';
import { refuser } from '../lib/refusal.js';
import { type PermissionFacts, permissionRefusal } from '../permissions/index.js';

export const refuseRequirement = refuser<RequirementRefusalCode>('REQUIREMENT_REFUSED');

export interface RequirementRefusal {
  code: RequirementRefusalCode;
  path: string;
  detail: string;
}

/** A requirement is drawn only with a live design: one withdrawn before any approval is refused by name. */
export function designWithdrawnRefusal(flow: string, path: string): RequirementRefusal {
  return {
    code: 'WORKFLOW_DESIGN_WITHDRAWN',
    path,
    detail: `design "${flow}" was withdrawn before any revision of it was approved, so no requirement is drawn with it; link a live design instead. Nothing was written.`,
  };
}

// Accept, return, agree, defer, link and repin are approvals (ADR 0007): whoever holds
// requirements.approve signs off, an agent or the revision's author included.
export function signoffRefusal(
  facts: PermissionFacts,
  act: string,
  permission: ProjectPermission = 'requirements.approve',
): RequirementRefusal | null {
  return permissionRefusal(facts, permission, act);
}

/**
 * A revision may be written only while no other revision of the requirement is open. The refusal
 * names the act that frees it, never the one refused for the same reason: a proposal is frozen, so
 * it is returned (requirements.approve) before it is rewritten, and a draft is rewritten or withdrawn.
 */
export function openRevisionRefusal(
  open: { revision: number; state: RevisionState } | null,
): RequirementRefusal | null {
  if (!open) return null;
  const n = open.revision;
  const way =
    open.state === 'proposed'
      ? `requirements.approve returns it (POST …/revisions/${n}/return) or accepts it (POST …/revisions/${n}/accept)`
      : `rewrite it (PUT …/revisions/${n}) or withdraw it (POST …/revisions/${n}/withdraw)`;
  return {
    code: 'REQUIREMENT_REVISION_OPEN',
    path: '/baseRevision',
    detail: `revision ${n} is ${open.state}, the one open revision; ${way}.`,
  };
}

/** The base a new or proposed revision names must still be the head. */
/**
 * A revision's title as the write takes it (ISS-829): absent names none; given, it is trimmed, not
 * blank and at most REQUIREMENT_TITLE_MAX characters, as a requirement's title is at creation. The
 * doors' schemas refuse the same shape first; this holds it for every caller of the write.
 */
export function titleRefusal(
  title: string | undefined,
  path = '/title',
): RequirementRefusal | null {
  if (title === undefined) return null;
  const text = title.trim();
  if (text.length > 0 && text.length <= REQUIREMENT_TITLE_MAX) return null;
  return {
    code: 'REQUIREMENT_TITLE_INVALID',
    path,
    detail:
      text.length === 0
        ? `the revision's title is blank: give the requirement's new title in a few words (1 to ${REQUIREMENT_TITLE_MAX} characters), or leave title out to keep the one it has.`
        : `the revision's title is ${text.length} characters: shorten it to ${REQUIREMENT_TITLE_MAX} or fewer, or leave title out to keep the one it has.`,
  };
}

export function staleBaseRefusal(
  base: number | null,
  head: number | null,
  path = '/baseRevision',
): RequirementRefusal | null {
  if (base === head) return null;
  return {
    code: 'REQUIREMENT_REVISION_STALE',
    path,
    detail: `the revision is based on ${base === null ? 'no revision' : `revision ${base}`}, but the head is ${head === null ? 'none yet' : `revision ${head}`}; read the head and write against it.`,
  };
}

export function stateRefusal(
  revision: number,
  state: RevisionState,
  want: 'draft' | 'proposed',
): RequirementRefusal | null {
  if (state === want) return null;
  if (state === 'withdrawn') {
    return {
      code: 'REQUIREMENT_REVISION_WITHDRAWN',
      path: '/revision',
      detail: `revision ${revision} was withdrawn; a withdrawn draft is never edited, proposed, accepted or returned again. Write a new revision to say what it said.`,
    };
  }
  return want === 'draft'
    ? {
        code: 'REQUIREMENT_REVISION_NOT_DRAFT',
        path: '/revision',
        detail:
          state === 'proposed'
            ? `revision ${revision} is proposed, so frozen; requirements.approve returns it to draft (POST …/revisions/${revision}/return), then PUT …/revisions/${revision} writes it.`
            : `revision ${revision} is ${state}; only a draft is written. Write a new revision to change what it says (POST …/revisions).`,
      }
    : {
        code: 'REQUIREMENT_REVISION_NOT_PROPOSED',
        path: '/revision',
        detail:
          state === 'draft'
            ? `revision ${revision} is draft; only a proposed revision is accepted or returned. Propose it first (POST …/revisions/${revision}/propose).`
            : `revision ${revision} is ${state}; only a proposed revision is accepted or returned.`,
      };
}

export interface LinkedDesign {
  workflowId: string;
  flow: string;
  designStatus: string | null;
  approvedRevision: number | null;
}

export interface LinkedContract {
  providerProjectId: string;
  /** `<project>/<contract>`. */
  contract: string;
  contractSlug: string;
  /** The newest approved version; null while none is approved, so nothing is pinned for it yet. */
  currentVersion: string | null;
}

// A requirement links a contract its project publishes or consumes (REQ-5 BC-1, BC-2); any other
// ref names nothing the project builds against.
export function contractLinkRefusal(input: {
  contract: string;
  publishes: readonly string[];
  consumes: readonly string[];
}): RequirementRefusal | null {
  if (input.publishes.includes(input.contract) || input.consumes.includes(input.contract)) {
    return null;
  }
  const known = [...input.publishes, ...input.consumes];
  return {
    code: 'REQUIREMENT_CONTRACT_UNKNOWN',
    path: '/contract',
    detail: `${input.contract} is neither published nor consumed by this project's interface (it names ${known.join(', ') || 'no contract'}); a requirement links a contract its project builds against.`,
  };
}

// FB-1649: the next acts in order, and a person named only where the project's gate asks for one
function noCurrentRevisionDetail(acceptAct: string | null): string {
  const acts =
    'the requirement has no current revision yet: propose its draft revision (`POST /api/projects/:id/requirements/:req/revisions/:n/propose`), then accept it with a reason (`POST /api/projects/:id/requirements/:req/revisions/:n/accept`), then agree it.';
  return acceptAct
    ? `${acts} The accept waits on a person here: ${acceptAct.replace(/,$/, '')}.`
    : `${acts} This project's gate asks no person for either, so the master holds both acts.`;
}

// An agree reads the current head and pins only current revisions: the named revision must
// be the head (REQUIREMENT_REVISION_STALE), the head must be current (REQUIREMENT_REVISION_NOT_CURRENT),
// and every linked design must hold an approved revision, each one named (REQUIREMENT_DESIGN_UNAPPROVED, Q10)
// The pin is the design's approved revision, as a build reads it; a newer revision only
// proposed does not unapprove the one already approved (HOP REQ-1 accept refused while rev 5 was proposed)
export function agreeRefusals(input: {
  status: RequirementStatus;
  named: number;
  head: number | null;
  headState: RevisionState | null;
  designs: readonly LinkedDesign[];
  /** true when re-baselining a revision accepted after agreed; false for draft → agreed. */
  rebaseline: boolean;
  /** The act `personGateOf(…, 'revisions')` names where the project's gate asks a person to accept; null where it asks none. */
  acceptAct?: string | null;
}): RequirementRefusal[] {
  const out: RequirementRefusal[] = [];
  if (!input.rebaseline && input.status !== 'draft') {
    out.push({
      code: 'REQUIREMENT_ALREADY_AGREED',
      path: '/revision',
      detail: `the requirement is ${input.status}; a change after the agree is a new revision, and accepting it re-baselines.`,
    });
    return out;
  }
  if (input.head === null || input.headState !== 'current') {
    out.push({
      code: 'REQUIREMENT_REVISION_NOT_CURRENT',
      path: '/revision',
      detail:
        input.head === null
          ? noCurrentRevisionDetail(input.acceptAct ?? null)
          : `revision ${input.head} is ${input.headState ?? 'unknown'}, not current; only a current revision is pinned in a baseline.`,
    });
  } else if (input.named !== input.head) {
    out.push(staleBaseRefusal(input.named, input.head, '/revision') as RequirementRefusal);
  }
  const unapproved = input.designs.filter((d) => d.approvedRevision === null);
  if (unapproved.length > 0) {
    out.push({
      code: 'REQUIREMENT_DESIGN_UNAPPROVED',
      path: '/workflows',
      detail: `every linked design is approved before the agree pins it; not approved: ${unapproved
        .map((d) => `"${d.flow}" (${d.workflowId}, ${d.designStatus ?? 'no design lifecycle'})`)
        .join(', ')}.`,
    });
  }
  return out;
}

// What a baseline records beside its pins: only that the near-duplicate read did not run on the
// head, so the agree says so rather than reading as if no near-duplicate exists. The readiness gate
// it once also recorded is retired (REQ-34 r2): the ready checklist's answers are on the move.
export function baselineDedup(dedup: RequirementDedupCheck): BaselineReadiness | null {
  if (dedup.ran) return null;
  return { gate: 'off', suggestionId: null, ready: false, failed: [], dedup };
}

/**
 * Linking an issue reads an agreed requirement: a draft or dropped one has nothing to deliver. Where
 * gate `link_requirement_agreed` is off (REQ-76 BC-4: yolo) a draft links too; a dropped or deferred
 * one never does, being out of the work under every profile.
 */
export function linkIssueRefusal(
  status: RequirementStatus,
  gate?: ResolvedGate,
): RequirementRefusal | null {
  if (isAgreedStatus(status)) return null;
  if (status === 'deferred') return deferredRefusal(status, 'linking an issue', '/issue');
  if (status === 'draft' && gate !== undefined && gate.mode !== 'enforce') return null;
  const refusal: RequirementRefusal = {
    code: 'REQUIREMENT_NOT_AGREED',
    path: '/issue',
    detail: `the requirement is ${status}; an issue links to a requirement once a person has agreed it.`,
  };
  return gate && status === 'draft' ? gateRefusal(gate, refusal) : refusal;
}

// A deferred requirement is out of the current release: nothing is signed off, agreed,
// re-pinned or linked to it until a person undefers it (REQUIREMENT_DEFERRED, ISS-85)
export function deferredRefusal(
  status: RequirementStatus,
  act: string,
  path = '',
): RequirementRefusal | null {
  if (status !== 'deferred') return null;
  return {
    code: 'REQUIREMENT_DEFERRED',
    path,
    detail: `the requirement is deferred out of the current release, so ${act} waits; a person undefers it first.`,
  };
}

/**
 * A dropped requirement is terminal (`REQUIREMENT_MACHINE`): no act brings it back, so it takes no
 * new revision, rewrite, proposal or accept. A draft it holds is withdrawn, never written on.
 */
export function droppedRefusal(
  status: RequirementStatus,
  key: string,
  act: string,
  path = '/revision',
): RequirementRefusal | null {
  if (status !== 'dropped') return null;
  return {
    code: 'REQUIREMENT_DROPPED',
    path,
    detail: `${key} is dropped, and dropped is terminal: no act brings a requirement back, so ${act} is refused. To carry the work again, write a new requirement (POST /api/projects/:id/requirements); a draft revision it still holds is withdrawn (POST …/requirements/${key}/revisions/<n>/withdraw { reason }). Nothing was written.`,
  };
}

export interface CriterionInput {
  code?: string | undefined;
  body: string;
  form?: CriterionForm | undefined;
  title?: string | null | undefined; // ISS-1131: left out keeps the one it had, `null` clears it
}

export interface LiveCriterion {
  id: string;
  code: string;
  body: string;
  form: CriterionForm;
  title: string | null;
}

interface CriteriaPlan {
  /** Rows of the base revision this revision keeps unchanged. */
  keep: string[];
  /** Rows of the base revision this revision retires (reworded or removed). */
  retire: string[];
  /** New wordings, each under a stable code: a reworded code keeps its code, a new one takes the next. */
  insert: { code: string; body: string; form: CriterionForm; title: string | null }[];
}

const codeNumber = (code: string) => Number(code.slice(3));

/** The wordings live at `revision`, in code order. */
export const liveAt = <
  T extends { code: string; sinceRevision: number; retiredRevision: number | null },
>(
  criteria: readonly T[],
  revision: number,
): T[] =>
  criteria
    .filter(
      (c) =>
        c.sinceRevision <= revision && (c.retiredRevision === null || c.retiredRevision > revision),
    )
    .sort((a, b) => codeNumber(a.code) - codeNumber(b.code));

/**
 * How a revision's criteria list becomes rows: a criterion naming a live code keeps it (unchanged,
 * or retired and re-worded under the same code), one naming no code takes the next code never used,
 * and a live code the list leaves out is retired. `ownCodes` are the codes a draft being rewritten
 * gave its new criteria on its earlier write; naming one keeps that code (FB-59).
 */
export function planCriteria(
  input: readonly CriterionInput[],
  live: readonly LiveCriterion[],
  highestCodeEver: number,
  ownCodes: ReadonlySet<string> = new Set(),
): { ok: true; plan: CriteriaPlan } | { ok: false; refusals: RequirementRefusal[] } {
  const refusals: RequirementRefusal[] = [];
  const byCode = new Map(live.map((c) => [c.code, c]));
  const seen = new Set<string>();
  const plan: CriteriaPlan = { keep: [], retire: [], insert: [] };
  const kept = input
    .map((c) => c.code)
    .filter(
      (code): code is string => code !== undefined && ownCodes.has(code) && !byCode.has(code),
    );
  let next = Math.max(highestCodeEver, ...kept.map(codeNumber));
  input.forEach((c, i) => {
    const form = c.form ?? 'statement';
    const body = c.body.trim();
    const titleFault = criterionTitleFault(c.title);
    if (titleFault) {
      refusals.push({
        code: 'CRITERION_TITLE_TOO_LONG',
        path: `/criteria/${i}/title`,
        detail: titleFault,
      });
    }
    const sent = c.title === undefined ? undefined : (c.title?.trim() ?? null) || null;
    // Scenario form is optional per project (Q12); when chosen, the body must read as
    // Given … When … Then, each keyword starting a line, or it is refused rather than stored unparsed
    if (form === 'scenario' && !scenarioParses(body)) {
      refusals.push({
        code: 'CRITERION_SCENARIO_UNPARSEABLE',
        path: `/criteria/${i}/body`,
        detail:
          'a scenario criterion reads Given …, When …, Then …, each keyword starting a line, in that order; write it as a statement otherwise.',
      });
    }
    if (c.code === undefined) {
      next += 1;
      plan.insert.push({ code: `BC-${next}`, body, form, title: sent ?? null });
      return;
    }
    if (seen.has(c.code)) {
      refusals.push({
        code: 'CRITERION_CODE_DUPLICATE',
        path: `/criteria/${i}/code`,
        detail: `${c.code} appears twice; a code names one criterion.`,
      });
      return;
    }
    seen.add(c.code);
    const prior = byCode.get(c.code);
    if (!prior && ownCodes.has(c.code)) {
      plan.insert.push({ code: c.code, body, form, title: sent ?? null });
      return;
    }
    if (!prior) {
      const known = [...byCode.keys(), ...ownCodes].filter((k, n, all) => all.indexOf(k) === n);
      const codes = known.sort((a, b) => codeNumber(a) - codeNumber(b)).join(', ') || 'none';
      const where =
        ownCodes.size > 0
          ? 'neither a live criterion of the revision this one is based on nor one this draft holds'
          : 'not a live criterion of the revision this one is based on';
      refusals.push({
        code: 'CRITERION_CODE_UNKNOWN',
        path: `/criteria/${i}/code`,
        detail: `${c.code} is ${where} (${codes}); a new criterion carries no code: leave \`code\` out and it is given the next one when the revision is written.`,
      });
      return;
    }
    const title = sent === undefined ? prior.title : sent;
    if (prior.body === body && prior.form === form && prior.title === title) {
      plan.keep.push(prior.id);
    } else {
      plan.retire.push(prior.id);
      plan.insert.push({ code: c.code, body, form, title });
    }
  });
  for (const c of live) if (!seen.has(c.code)) plan.retire.push(c.id);
  if (refusals.length) return { ok: false, refusals };
  plan.insert.sort((a, b) => codeNumber(a.code) - codeNumber(b.code));
  return { ok: true, plan };
}

interface BaselinePin {
  workflowId: string;
  designRevision: number;
}

interface PinPosition {
  flow: string;
  /** The design's own title, the name a person reads; absent, the flow slug stands in. */
  title?: string | null;
  pinned: number | null;
  approved: number | null;
}

// The one detector of a pin that has fallen behind (D14, ISS-86): the standing reads it to
// say "re-pin" and the re-pin act reads it to refuse when nothing moved, so the two cannot disagree
export function stalePinsOf(
  positions: readonly PinPosition[],
): { flow: string; title: string; pinned: number | null; approved: number }[] {
  return positions.flatMap((p) =>
    p.approved !== null && (p.pinned === null || p.approved > p.pinned)
      ? [{ flow: p.flow, title: p.title ?? p.flow, pinned: p.pinned, approved: p.approved }]
      : [],
  );
}

interface ContractPin {
  providerProjectId: string;
  contractSlug: string;
  contractVersion: string;
}

// The one detector of a contract pin behind its contract: a linked contract whose current version
// is not the one the latest baseline pins, including one approved since the agree pinned none.
export function staleContractPinsOf(
  contracts: readonly LinkedContract[],
  pins: readonly ContractPin[],
): { contract: string; pinned: string | null; current: string }[] {
  return contracts.flatMap((c) => {
    if (c.currentVersion === null) return [];
    const pin = pins.find(
      (p) => p.providerProjectId === c.providerProjectId && p.contractSlug === c.contractSlug,
    );
    return pin?.contractVersion === c.currentVersion
      ? []
      : [{ contract: c.contract, pinned: pin?.contractVersion ?? null, current: c.currentVersion }];
  });
}

// A re-pin writes a baseline of the head with no text revision (ISS-86): an agreed
// requirement (an accepted one is delivered, and a draft has nothing to move), the head named and
// current, every linked design approved (the agree's own guards), and at least one linked design
// unpinned or approved past what the latest baseline pins, else REQUIREMENT_PINS_CURRENT
export function repinRefusals(input: {
  status: RequirementStatus;
  named: number;
  head: number | null;
  headState: RevisionState | null;
  designs: readonly LinkedDesign[];
  pins: readonly BaselinePin[] | null;
  contracts: readonly LinkedContract[];
  contractPins: readonly ContractPin[];
  /** An accepted mockup of the head the latest baseline does not pin, or a pinned one no longer accepted. */
  mockupsMoved?: boolean;
}): RequirementRefusal[] {
  const deferred = deferredRefusal(input.status, 're-pinning it', '/revision');
  if (deferred) return [deferred];
  if (!isDeliveringStatus(input.status)) {
    return [
      {
        code: 'REQUIREMENT_NOT_AGREED',
        path: '/revision',
        detail: `the requirement is ${input.status}; a re-pin moves the baseline of an agreed requirement, so a draft is agreed first and an accepted one is delivered.`,
      },
    ];
  }
  const guards = agreeRefusals({ ...input, rebaseline: true });
  if (guards.length) return guards;
  if (input.pins === null) {
    return [
      {
        code: 'REQUIREMENT_NOT_AGREED',
        path: '/revision',
        detail: `revision ${input.named} has no baseline to re-pin; accepting it re-baselines.`,
      },
    ];
  }
  const pins = input.pins;
  const positions = input.designs.map((d) => ({
    flow: d.flow,
    pinned: pins.find((p) => p.workflowId === d.workflowId)?.designRevision ?? null,
    approved: d.approvedRevision,
  }));
  const contractsMoved = staleContractPinsOf(input.contracts, input.contractPins).length > 0;
  if (stalePinsOf(positions).length === 0 && !contractsMoved && !input.mockupsMoved) {
    return [
      {
        code: 'REQUIREMENT_PINS_CURRENT',
        path: '/revision',
        detail: `the latest baseline of revision ${input.named} already pins every linked design at its approved revision, every linked contract at its current version and every accepted mockup; there is nothing to re-pin.`,
      },
    ];
  }
  return [];
}
