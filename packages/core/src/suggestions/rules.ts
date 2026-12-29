/**
 * The guards of workflow `suggestion-lifecycle` rev 9, as pure functions over what the service read:
 * which payload a kind takes and on which target, whether the base is still the head, the open
 * queue's cap, who may withdraw, and what a decided row refuses. Every refusal is named; the
 * service answers it with nothing written, except a stale base on accept, which marks the row stale.
 */

import { createHash } from 'node:crypto';
import type {
  ContractWaitTarget,
  ContractWaitTargetRefusal,
} from '@forge/contracts/contract-waits';
import { ISSUE_TERMINAL_STATUSES } from '@forge/contracts/issue-machine';
import {
  isRetiredSuggestionKind,
  SUGGESTION_MAX_OPEN_PER_TARGET,
  SUGGESTION_PAYLOADS,
  type SuggestionKind,
  type SuggestionRefusal,
  type SuggestionStatus,
  type SuggestionTargetType,
} from '@forge/contracts/suggestions';
import { stableStringify } from '../lib/canonical-json.js';
import { type PermissionFacts, permissionRefusal } from '../permissions/index.js';

/** A retired kind, refused by name at every propose and accept (RETIRED_SUGGESTION_KINDS). */
export function retiredKindRefusal(kind: string): SuggestionRefusal | null {
  if (!isRetiredSuggestionKind(kind)) return null;
  return {
    code: 'SUGGESTION_KIND_RETIRED',
    path: '/kind',
    detail: `${kind} is retired: the requirement's ready checklist decides readiness (REQ-34 BC-3), so no ${kind} suggestion is proposed or accepted. Answer the ready checklist on the requirement instead.`,
  };
}

// Kind is not retired (SUGGESTION_KIND_RETIRED), the payload parses for it
// (SUGGESTION_PAYLOAD_INVALID), on a target the kind takes (SUGGESTION_TARGET_INVALID)
export function payloadRefusal(
  kind: SuggestionKind,
  target: SuggestionTargetType,
  payload: unknown,
): SuggestionRefusal | null {
  const retired = retiredKindRefusal(kind);
  if (retired) return retired;
  const spec = SUGGESTION_PAYLOADS[kind];
  if (!(spec.targets as readonly string[]).includes(target)) {
    return {
      code: 'SUGGESTION_TARGET_INVALID',
      path: '/target',
      detail: `a ${kind} suggestion targets ${spec.targets.join(' or ')}, not ${target}.`,
    };
  }
  const parsed = spec.schema.safeParse(payload);
  if (parsed.success) return null;
  const at = (path: readonly PropertyKey[]) =>
    `/payload${path.length ? `/${path.map(String).join('/')}` : ''}`;
  const faults = parsed.error.issues.map((i) => `${at(i.path)}: ${i.message}`);
  const shape = shapeOf(spec.schema);
  return {
    code: 'SUGGESTION_PAYLOAD_INVALID',
    path: at(parsed.error.issues[0]?.path ?? []),
    detail: `the ${kind} payload does not parse: ${faults.join('; ') || 'invalid'}.${shape ? ` A ${kind} payload takes ${shape}.` : ''}`,
  };
}

function shapeOf(schema: unknown): string | null {
  const fields = (schema as { shape?: Record<string, { isOptional?: () => boolean }> }).shape;
  if (!fields || typeof fields !== 'object') return null;
  const names = Object.entries(fields).map(([k, v]) => (v.isOptional?.() ? `${k}?` : k));
  return names.length ? `{ ${names.join(', ')} }` : null;
}

/** What two suggestions saying the same thing share, whatever order their keys came in. */
export function fingerprintOf(kind: SuggestionKind, payload: unknown): string {
  return createHash('sha256')
    .update(`${kind}\u0000${stableStringify(payload)}`)
    .digest('hex')
    .slice(0, 32);
}

// The base a suggestion names is the target's head when it is written and when it is
// accepted (compare-and-set); otherwise SUGGESTION_BASE_STALE naming both revisions. A revision_diff
// on a requirement with an open (draft or proposed) revision builds on that one instead: the BA
// improves a new requirement's draft (REQ-30 BC-3; owner ruling REQ-34 r2, gate as little as possible).
// A target that holds no revision is based on none, so a number there is answered with the base
// that is valid, null, rather than an invitation to try another number (FB-152)
export function baseStaleRefusal(
  base: number | null,
  head: number | null,
  open: { revision: number; state: string } | null = null,
): SuggestionRefusal | null {
  if (base === (open ? open.revision : head)) return null;
  const name = (n: number | null) => (n === null ? 'no revision' : `revision ${n}`);
  const detail = open
    ? `the suggestion is based on ${name(base)}, but revision ${open.revision} is open (${open.state}) and a revision suggestion builds on the open revision; it is stale. Read the requirement and propose against revision ${open.revision}.`
    : head === null
      ? `the suggestion is based on ${name(base)}, but the target holds no revision, so a suggestion on it is based on none; send baseRevision: null, not a revision number.`
      : `the suggestion is based on ${name(base)}, but the target's head is ${name(head)}; it is stale. Read the head and propose against it.`;
  return { code: 'SUGGESTION_BASE_STALE', path: '/baseRevision', detail };
}

// A suggestion records the revision it was made against (REQ-8 BC-1): on a target that holds
// revisions, a write naming none is refused by name rather than stored against nothing
export function baseRequiredRefusal(
  base: number | null,
  head: number | null,
  target: string,
): SuggestionRefusal | null {
  if (base !== null || head === null) return null;
  return {
    code: 'SUGGESTION_BASE_REQUIRED',
    path: '/baseRevision',
    detail: `a suggestion records the revision it was made against, and this ${target} is at revision ${head}; read it and send baseRevision: ${head}.`,
  };
}

export function duplicateRefusal(twinId: string | null): SuggestionRefusal | null {
  if (!twinId) return null;
  return {
    code: 'SUGGESTION_DUPLICATE',
    path: '/payload',
    detail: `suggestion ${twinId} already proposes the same change on this target and is still open.`,
  };
}

// a rejected suggestion is recorded and not suggested again (REQ-10 BC-8): the same change on the
// same target, rejected once, is refused naming the rejection
export function rejectedBeforeRefusal(
  rejected: { id: string; reason: string | null } | null,
): SuggestionRefusal | null {
  if (!rejected) return null;
  return {
    code: 'SUGGESTION_REJECTED_BEFORE',
    path: '/payload',
    detail: `suggestion ${rejected.id} proposed the same change on this target and was rejected${rejected.reason ? ` (${rejected.reason})` : ''}; a rejected suggestion is not suggested again.`,
  };
}

// A suggestion names the one it supersedes among its own project's (ISS-568): an id this project does
// not hold is refused the same whether it exists nowhere or in another project, so no other project's
// suggestion is confirmed to exist
export function supersedesUnknownRefusal(
  supersedes: string | null,
  heldByProject: boolean,
): SuggestionRefusal | null {
  if (supersedes === null || heldByProject) return null;
  return {
    code: 'SUGGESTION_SUPERSEDES_UNKNOWN',
    path: '/supersedes',
    detail: `this project holds no suggestion ${supersedes}; supersedes names an earlier suggestion of the same project by its id, or is left out.`,
  };
}

// At most 5 proposed suggestions wait on one target; a 6th is SUGGESTION_QUEUE_FULL
export function queueFullRefusal(openOnTarget: number): SuggestionRefusal | null {
  if (openOnTarget < SUGGESTION_MAX_OPEN_PER_TARGET) return null;
  return {
    code: 'SUGGESTION_QUEUE_FULL',
    path: '/target',
    detail: `${openOnTarget} suggestions already wait on this target (at most ${SUGGESTION_MAX_OPEN_PER_TARGET}); one is decided before another is proposed.`,
  };
}

// workflow requirement-to-delivery step `breakdown`: proposing or revising one takes suggestions.write
export const breakdownProposerRefusal = (facts: PermissionFacts): SuggestionRefusal | null =>
  permissionRefusal(facts, 'suggestions.write', 'proposing a breakdown');

// one open breakdown suggestion per requirement revision (step `breakdown` idempotency)
export function breakdownOpenRefusal(
  openId: string | null,
  revision: number | null,
): SuggestionRefusal | null {
  if (!openId) return null;
  return {
    code: 'SUGGESTION_BREAKDOWN_OPEN',
    path: '/target',
    detail: `breakdown suggestion ${openId} is still open on revision ${revision ?? '?'}; a revision holds one open breakdown. A holder of suggestions.approve accepts or rejects it first.`,
  };
}

// A rejection carries its reason, which feeds the next suggestion on that target
export function rejectReasonRefusal(reason: string | null | undefined): SuggestionRefusal | null {
  if (reason?.trim()) return null;
  return {
    code: 'SUGGESTION_REJECT_REASON_REQUIRED',
    path: '/reason',
    detail: 'a rejected suggestion says why, so the assistant does not propose it again.',
  };
}

// A decided suggestion stays decided: accept, reject or withdraw after it is SUGGESTION_DECIDED
export function decidedRefusal(status: SuggestionStatus): SuggestionRefusal | null {
  if (status === 'proposed') return null;
  return {
    code: 'SUGGESTION_DECIDED',
    path: '/status',
    detail: `the suggestion is ${status}; only a proposed suggestion is accepted, rejected or withdrawn.`,
  };
}

export function withdrawRefusal(
  userId: string,
  producerId: string | null,
): SuggestionRefusal | null {
  if (producerId !== null && producerId === userId) return null;
  return {
    code: 'SUGGESTION_WITHDRAW_FORBIDDEN',
    path: '',
    detail: `${userId} did not produce this suggestion; its producer withdraws it, a holder of suggestions.approve rejects it with a reason.`,
  };
}

export function unchangedRevisionRefusal(
  before: string,
  after: string,
  id: string,
): SuggestionRefusal | null {
  if (before !== after) return null;
  return {
    code: 'SUGGESTION_REVISION_UNCHANGED',
    path: '/payload',
    detail: `the payload proposes exactly what suggestion ${id} proposes; accept it as it stands, or change the payload.`,
  };
}

type Breakdown = ReturnType<(typeof SUGGESTION_PAYLOADS)['breakdown']['schema']['parse']>;

/** A design the requirement's latest baseline pins, which a breakdown issue may build. */
export interface PinnedDesign {
  workflowId: string;
  flow: string;
}

// Each breakdown issue builds a design its baseline pins: `builds` names a pinned flow or
// null for none; left out, the one pinned design is taken, none links nothing, and several are
// SUGGESTION_BUILD_UNNAMED; a flow the baseline does not pin is SUGGESTION_BUILD_UNPINNED (ISS-117)
export function breakdownBuilds(
  p: Breakdown,
  pins: readonly PinnedDesign[],
): { builds: (PinnedDesign | null)[]; refusals: SuggestionRefusal[] } {
  const refusals: SuggestionRefusal[] = [];
  const pinned = pins.map((d) => d.flow).join(', ') || 'none';
  const builds = p.issues.map((issue, i): PinnedDesign | null => {
    const path = `/payload/issues/${i}/builds`;
    if (issue.builds === null) return null;
    if (issue.builds === undefined) {
      if (pins.length <= 1) return pins[0] ?? null;
      refusals.push({
        code: 'SUGGESTION_BUILD_UNNAMED',
        path,
        detail: `the baseline pins several designs (${pinned}); name the one this issue builds in builds, or builds: null when it builds none.`,
      });
      return null;
    }
    const found = pins.find((d) => d.flow === issue.builds);
    if (found) return found;
    refusals.push({
      code: 'SUGGESTION_BUILD_UNPINNED',
      path,
      detail: `${issue.builds} is not a design the requirement's latest baseline pins (${pinned}); an issue builds a pinned design, or builds: null.`,
    });
    return null;
  });
  p.issues.forEach((issue, i) => {
    if (builds[i] !== null || (issue.builds === undefined && pins.length > 1)) return;
    for (const field of ['steps', 'observedSteps'] as const) {
      if (!issue[field]) continue;
      refusals.push({
        code: 'SUGGESTION_BUILD_STEPS_UNBUILT',
        path: `/payload/issues/${i}/${field}`,
        detail: `issue ${i} names ${field} but builds no design; they are nodes of the design it builds, so name that design in builds.`,
      });
    }
  });
  return { builds, refusals };
}

/** The first blockedBy entry that closes a cycle among the proposed issues, as [issue, entry]. */
function cycleAt(p: Breakdown): [number, number] | null {
  const state = new Map<number, 'open' | 'done'>();
  const visit = (i: number): [number, number] | null => {
    state.set(i, 'open');
    for (const [j, k] of (p.issues[i]?.blockedBy ?? []).entries()) {
      if (typeof k !== 'number' || k >= p.issues.length || k === i) continue;
      if (state.get(k) === 'open') return [i, j];
      const found = state.has(k) ? null : visit(k);
      if (found) return found;
    }
    state.set(i, 'done');
    return null;
  };
  for (let i = 0; i < p.issues.length; i++) {
    const found = state.has(i) ? null : visit(i);
    if (found) return found;
  }
  return null;
}

function cycleFault(p: Breakdown): SuggestionRefusal[] {
  const cycle = cycleAt(p);
  if (!cycle) return [];
  return [
    {
      code: 'SUGGESTION_PAYLOAD_INVALID',
      path: `/payload/issues/${cycle[0]}/blockedBy/${cycle[1]}`,
      detail:
        'the blockedBy edges among the proposed issues form a cycle, so none of them could ever start.',
    },
  ];
}

function indexFaults(p: Breakdown, i: number): SuggestionRefusal[] {
  return (p.issues[i]?.blockedBy ?? []).flatMap((k, j): SuggestionRefusal[] =>
    typeof k === 'number' && (k >= p.issues.length || k === i)
      ? [
          {
            code: 'SUGGESTION_PAYLOAD_INVALID',
            path: `/payload/issues/${i}/blockedBy/${j}`,
            detail: `blockedBy names issue index ${k}, which is ${k === i ? 'this issue itself' : `outside the ${p.issues.length} proposed issues`}.`,
          },
        ]
      : [],
  );
}

// A breakdown's blockedBy edges among its own proposed issues name another issue of it, inside the
// breakdown, without a cycle (SUGGESTION_PAYLOAD_INVALID by path). The accept refuses by this rule and
// a breakdown's read shows the same refusal (breakdown-read.ts:blockersIn), so the two never differ
export function blockerFaults(p: Breakdown): SuggestionRefusal[] {
  return [...cycleFault(p), ...p.issues.flatMap((_, i) => indexFaults(p, i))];
}

// A breakdown's traces name BCs live at its base revision and its blockedBy edges hold
// (blockerFaults), at propose and at accept (SUGGESTION_PAYLOAD_INVALID by path)
export function breakdownFaults(
  p: Breakdown,
  codes: ReadonlyMap<string, unknown>,
  revision: number,
): SuggestionRefusal[] {
  const traces = (i: number): SuggestionRefusal[] =>
    (p.issues[i]?.criteria ?? []).flatMap((c, j): SuggestionRefusal[] =>
      codes.has(c.tracesTo)
        ? []
        : [
            {
              code: 'SUGGESTION_PAYLOAD_INVALID',
              path: `/payload/issues/${i}/criteria/${j}/tracesTo`,
              detail: `${c.tracesTo} is not a business criterion of revision ${revision}; it holds ${[...codes.keys()].join(', ') || 'none'}.`,
            },
          ],
    );
  return [...cycleFault(p), ...p.issues.flatMap((_, i) => [...traces(i), ...indexFaults(p, i)])];
}

/** An existing issue a breakdown names as a blocker, as it was read; null when nothing answers. */
interface BlockerFound {
  key: string;
  projectId: string;
  status: string;
  archived: boolean;
}

// A blocker named by key or uuid is a live issue of this project: one that does not
// resolve here is SUGGESTION_BLOCKER_UNKNOWN (another project's included), a closed, dropped or
// archived one SUGGESTION_BLOCKER_TERMINAL, since a blocks edge on it holds nothing back (ISS-89)
export function blockerRefusal(
  path: string,
  ref: string,
  projectId: string,
  found: BlockerFound | null,
  unreadable: string | null = null,
): SuggestionRefusal | null {
  if (!found || found.projectId !== projectId) {
    return {
      code: 'SUGGESTION_BLOCKER_UNKNOWN',
      path,
      detail: unreadable
        ? `blockedBy entry "${ref}" is neither an issue of this project nor an index: ${unreadable}`
        : found
          ? `blockedBy entry "${ref}" is an issue of another project; a blocks edge stays inside one project.`
          : `blockedBy entry "${ref}" names no issue of this project; a string names an existing issue by key (ISS-12) or uuid, a number another issue of this breakdown.`,
    };
  }
  if (found.archived || (ISSUE_TERMINAL_STATUSES as readonly string[]).includes(found.status)) {
    return {
      code: 'SUGGESTION_BLOCKER_TERMINAL',
      path,
      detail: `blockedBy entry ${found.key} is ${found.archived ? 'archived' : found.status}, so a blocks edge on it would hold nothing back; name a live issue, or leave it out.`,
    };
  }
  return null;
}

type WaitCheck<T> = (
  wait: ContractWaitTarget,
) => Promise<
  { ok: true; value: T } | { ok: false; refusals: readonly ContractWaitTargetRefusal[] }
>;

// A breakdown issue's contract waits are refused by the names the wait door uses, each at its own
// path, at propose and again at accept; two on one contract are CONTRACT_WAIT_DUPLICATE, since an
// issue holds one live wait per contract (requirement-to-delivery `breakdown`)
export async function breakdownWaitTargets<T>(
  p: Breakdown,
  check: WaitCheck<T>,
): Promise<{ refusals: SuggestionRefusal[]; waits: T[][] }> {
  const refusals: SuggestionRefusal[] = [];
  const waits: T[][] = [];
  for (const [i, issue] of p.issues.entries()) {
    const held: T[] = [];
    const named = new Set<string>();
    for (const [j, wait] of (issue.contractWaits ?? []).entries()) {
      const path = `/payload/issues/${i}/contractWaits/${j}`;
      if (named.has(wait.contract)) {
        refusals.push({
          code: 'CONTRACT_WAIT_DUPLICATE',
          path: `${path}/contract`,
          detail: `issue ${i} already waits on ${wait.contract}; an issue waits on one version of a contract, so name the highest it needs once.`,
        });
        continue;
      }
      named.add(wait.contract);
      const out = await check(wait);
      if (out.ok) held.push(out.value);
      else refusals.push(...out.refusals.map((r) => ({ ...r, path: `${path}${r.path}` })));
    }
    waits.push(held);
  }
  return { refusals, waits };
}
