// The tier of what an agent acts on (ISS-2034, ISS-2035, REQ-141): core reads which tier a resource
// is from the project's own declarations and refuses, by name, an act the tier does not reach. What a
// tier allows is the project's `tier-policy` teaching text (REQ-140 BC-1), else the starting policy.

import { BOX_MODES } from '@forge/contracts/boxes';
import type { ActorAgency } from '@forge/contracts/permissions';
import {
  effectiveTierAllows,
  type PolicyTiers,
  previewTierOn,
  TIER_BOUNDARY,
  TIER_POLICY_SLUG,
  type TierAct,
  type TierFacts,
  type TierReach,
  type TierRead,
  type TierResource,
  type TierResourceKind,
  tierActRefusalDetail,
  tierOfResource,
  tierReachOf,
} from '@forge/contracts/tiers';
import { type Refusal, RefusalError } from '../lib/refusal.js';
import { projectConfigPorts } from './ports.js';
import { type ProductionActDetail, recordProductionAct } from './production-acts.js';
import { environmentsOf } from './release-path.js';
import { readProjectConfig } from './service.js';
import {
  type ApprovedResource,
  approvalDetail,
  approvalFor,
  keepHeldAct,
} from './tier-approvals.js';
import {
  looseningRefusals,
  policyLoosenings,
  policyReadOf,
  serverLoosenings,
} from './tier-loosening.js';
import { policyInForce, type TierPolicySource } from './tier-policy.js';

/** The project's declarations a tier is read from; a project with no document or policy has none. */
export async function readTierFacts(projectId: string): Promise<TierFacts> {
  return (await factsAndSource(projectId)).facts;
}

async function factsAndSource(
  projectId: string,
): Promise<{ facts: TierFacts; source: TierPolicySource }> {
  const [held, { policy: tiers, source }] = await Promise.all([
    readProjectConfig(projectId),
    policyInForce(projectId),
  ]);
  const facts: TierFacts = {
    environments: Object.fromEntries(
      held ? environmentsOf(held.document).map((e) => [e.name, e.declaration.tier]) : [],
    ),
    declared: tiers.declared ?? {},
    allows: effectiveTierAllows(tiers.allows),
  };
  return { facts, source };
}

export type TierDecision = TierRead & { reach: TierReach; resource: TierResource; act: TierAct };

export function tierDecisionFrom(
  facts: TierFacts,
  resource: TierResource,
  act: TierAct,
): TierDecision {
  return { ...tierReachOf(resource, act, facts), resource, act };
}

export async function tierDecisionOf(
  projectId: string,
  resource: TierResource,
  act: TierAct,
): Promise<TierDecision> {
  return { ...tierReachOf(resource, act, await readTierFacts(projectId)), resource, act };
}

/** The refusal for an act the tier does not let an agent make alone, naming who may grant it. */
export function tierActRefusal(
  decision: TierDecision,
  grantors: string,
  instead?: string,
  subject?: string,
): Refusal {
  const { resource, tier, via, act, reach } = decision;
  const detail = tierActRefusalDetail({
    kind: resource.kind,
    name: resource.name ?? 'every environment',
    tier,
    act,
    reach,
    grantors,
    via,
    instead,
    subject: resource.name ? undefined : subject,
  });
  return { code: 'TIER_ACT_EXCEEDS', path: `/${resource.kind}`, detail };
}

export function tierActExceeds(
  decision: TierDecision,
  grantors: string,
  instead?: string,
  subject?: string,
): RefusalError {
  return new RefusalError(
    [tierActRefusal(decision, grantors, instead, subject)],
    'TIER_ACT_EXCEEDS',
  );
}

export type HeldResource = TierResource & {
  kind: Exclude<TierResourceKind, 'box'>;
  unnamed?: string;
};

export async function admittedAt(
  projectId: string,
  decision: TierDecision,
  resources: ApprovedResource[],
  door: string | null = null,
) {
  if (decision.reach === 'allow') return true;
  if (decision.reach !== 'approval') return false;
  if ((await approvalFor(projectId, resources, decision.act)) !== null) return true;
  await keepHeldAct(projectId, decision.act, resources, door);
  return false;
}

/** What the act's record names where it is not the tier resource: the app or database acted on. */
export interface RecordedAs {
  resource: { kind: string; name: string | null };
  detail?: ProductionActDetail;
}

export async function requireAgentTier(
  projectId: string,
  agency: 'human' | 'agent' | string,
  resource: HeldResource,
  act: TierAct,
  grantors: string,
  instead?: string | ((tier: TierDecision['tier']) => string),
  door: string | null = `${resource.kind}.${act}`,
  recordedAs?: RecordedAs,
): Promise<void> {
  if (agency !== 'agent') return;
  const decision = await tierDecisionOf(projectId, resource, act);
  const word = decision.reach === 'approval' ? await approvalFor(projectId, [resource], act) : null;
  if (decision.reach === 'allow' || word) {
    if (door === null) return;
    const detail = { ...recordedAs?.detail, ...(word ? approvalDetail(word) : {}) };
    await recordProductionAct({
      projectId,
      tier: decision.tier,
      act,
      door,
      resource: recordedAs?.resource ?? { kind: resource.kind, name: resource.name ?? null },
      agency,
      ...(Object.keys(detail).length > 0 ? { detail } : {}),
    });
    return;
  }
  if (decision.reach === 'approval') await keepHeldAct(projectId, act, [resource], door);
  throw tierActExceeds(
    decision,
    grantors,
    typeof instead === 'function' ? instead(decision.tier) : instead,
    resource.unnamed,
  );
}

export async function recordAgentAct(input: {
  projectId: string;
  agency: 'human' | 'agent' | string | null | undefined;
  resource: TierResource;
  act: TierAct;
  door: string;
  userId?: string | null;
  detail?: ProductionActDetail;
}): Promise<void> {
  if (input.agency !== 'agent') return;
  const { tier } = await tierDecisionOf(input.projectId, input.resource, input.act);
  await recordProductionAct({
    projectId: input.projectId,
    tier,
    act: input.act,
    door: input.door,
    resource: { kind: input.resource.kind, name: input.resource.name ?? null },
    agency: input.agency,
    ...(input.userId !== undefined ? { userId: input.userId } : {}),
    ...(input.detail ? { detail: input.detail } : {}),
  });
}

export async function boxWriteTier(
  projectId: string,
  mode: string,
): Promise<TierDecision & { declared: boolean }> {
  const policy = await policyInForce(projectId).then(
    (held) => held.policy,
    (err: unknown): PolicyTiers | null => {
      if (err instanceof RefusalError && err.fallbackCode === 'TIER_POLICY_MALFORMED') return null;
      throw err;
    },
  );
  const declared = policy?.declared ?? {};
  const resource = { kind: 'box', name: mode } as const;
  const facts = { environments: {}, declared, allows: effectiveTierAllows(policy?.allows) };
  const read = tierDecisionFrom(facts, resource, 'write');
  return {
    ...read,
    via: policy
      ? read.via
      : `the \`${TIER_POLICY_SLUG}\` text in force does not read as a policy, so it declares no box, and a box reads as ${read.tier}`,
    declared: declared[`box:${mode}`] !== undefined,
  };
}

export async function readTierView(projectId: string) {
  const { facts, source } = await factsAndSource(projectId);
  return {
    policy: { slug: TIER_POLICY_SLUG, ...source },
    environments: Object.keys(facts.environments).map((name) => ({
      name,
      ...tierOfResource({ kind: 'environment', name }, facts),
    })),
    previews: Object.keys(facts.environments).map((name) => ({
      environment: name,
      ...previewTierOn(name, facts),
    })),
    declared: facts.declared,
    allows: facts.allows,
    boundary: TIER_BOUNDARY,
    undeclared:
      'a resource the project does not declare reads as the production tier, and a box as development: box use is never refused for its tier, only recorded with a warning',
  };
}

export type TierPolicyText = { body: string; locked: boolean } | null;

export async function tierPolicyLooseningRefusals(input: {
  projectId: string | null;
  permission: 'project.admin' | 'org.admin' | 'instance admin';
  was: TierPolicyText;
  now: TierPolicyText;
  way: string;
}): Promise<Refusal[]> {
  const { projectId, permission, was, now, way } = input;
  if (was?.body === now?.body && was?.locked === now?.locked) return [];
  const [held, servers] =
    projectId === null
      ? [null, []]
      : await Promise.all([
          readProjectConfig(projectId),
          projectConfigPorts().serversHeld(projectId),
        ]);
  const environments = Object.fromEntries(
    held ? environmentsOf(held.document).map((e) => [e.name, e.declaration.tier]) : [],
  );
  const opened = policyLoosenings(
    policyReadOf(was),
    policyReadOf(now),
    projectId === null ? null : { environments, servers },
  );
  return looseningRefusals(opened, permission, way);
}

export async function tierPolicyUnknownRefusals(
  projectId: string,
  was: TierPolicyText,
  now: TierPolicyText,
): Promise<Refusal[]> {
  const before: PolicyTiers = policyReadOf(was).policy;
  const added = Object.keys(policyReadOf(now).policy.declared ?? {}).filter(
    (key) => before.declared?.[key] === undefined,
  );
  if (added.length === 0) return [];
  const [held, servers] = await Promise.all([
    readProjectConfig(projectId),
    projectConfigPorts().serversHeld(projectId),
  ]);
  const environments = held ? environmentsOf(held.document).map((e) => e.name) : [];
  const names: Record<string, readonly string[]> = {
    environment: environments,
    preview: environments,
    server: servers.map((s) => s.name),
    box: BOX_MODES,
  };
  return added.flatMap((key) => {
    const at = key.indexOf(':');
    const kind = key.slice(0, at);
    const known = names[kind];
    if (known === undefined || known.includes(key.slice(at + 1))) return [];
    const holds = known.join(', ') || 'none';
    return [
      {
        code: 'TIER_RESOURCE_UNKNOWN',
        path: `/body/declared/${key}`,
        detail:
          kind === 'preview'
            ? `\`${key}\` names no environment of this project, and a preview is named by the environment it talks to: name one of ${holds}, or declare the environment in the project document first`
            : `\`${key}\` names no ${kind} of this project, so nothing would read its tier: name one of ${holds}${kind === 'environment' ? ', or declare it in the project document first' : ''}`,
      },
    ];
  });
}

export async function serverLooseningRefusals(input: {
  projectId: string;
  agency: ActorAgency | undefined;
  name: string;
  was: string;
  now: string | null;
}): Promise<Refusal[]> {
  const { projectId, agency, name, was, now } = input;
  if (agency !== 'agent' || was === now) return [];
  const { allows } = await readTierFacts(projectId);
  return looseningRefusals(
    serverLoosenings(name, was, now, allows),
    'project.admin',
    `To propose a tier, write \`server:${name}\` under \`declared\` in the tier policy (PUT /api/projects/${projectId}/teaching/${TIER_POLICY_SLUG}): the text waits as a candidate until that person activates it.`,
  );
}
