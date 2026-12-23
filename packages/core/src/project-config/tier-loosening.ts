// What a change of a project's tiers opens to an agent (ISS-2034, REQ-141 BC-3). Each act's reach is
// compared before and after, so no sequence of an agent's own writes ends wider than it began.

import {
  effectiveTierAllows,
  type PolicyTiers,
  RESOURCE_TIERS,
  type ResourceTier,
  readTierPolicy,
  STRICTEST_TIER,
  TIER_ACTS,
  TIER_POLICY_SLUG,
  TIER_REACHES,
  type TierAllows,
  type TierFacts,
  type TierRead,
  type TierResource,
  type TierResourceKind,
  tierOfResource,
} from '@forge/contracts/tiers';
import { jsonPointer, type Refusal } from '../lib/refusal.js';
import { sitesOf } from './promotion-path.js';
import type { EnvironmentDeclaration, ProjectDocument } from './schema.js';
import { policyInForce } from './tier-policy.js';

export interface Loosening {
  path: string;
  says: string;
}

type Environments = Readonly<Record<string, EnvironmentDeclaration>>;

const looserTier = (now: ResourceTier, was: ResourceTier) =>
  RESOURCE_TIERS.indexOf(now) < RESOURCE_TIERS.indexOf(was);

const openedActs = (was: TierAllows[ResourceTier], now: TierAllows[ResourceTier]) =>
  TIER_ACTS.filter((act) => TIER_REACHES.indexOf(now[act]) > TIER_REACHES.indexOf(was[act]));

const list = (names: readonly string[]) => names.map((n) => `\`${n}\``).join(', ');

function allowsLoosened(was: TierAllows, now: TierAllows): Loosening[] {
  return RESOURCE_TIERS.flatMap((tier) =>
    openedActs(was[tier], now[tier]).map((act) => ({
      path: `/body/allows/${tier}/${act}`,
      says: `${tier} would allow an agent \`${act}\` as \`${now[tier][act]}\`, where it is \`${was[tier][act]}\``,
    })),
  );
}

function tierLoosened(
  resource: { kind: TierResourceKind; name: string },
  was: TierRead,
  now: TierRead,
  allows: { was: TierAllows; now: TierAllows },
  path: string,
): Loosening[] {
  if (!looserTier(now.tier, was.tier)) return [];
  const opened = openedActs(allows.was[was.tier], allows.now[now.tier]);
  if (was.tier !== STRICTEST_TIER && opened.length === 0) return [];
  return [
    {
      path,
      says: `${resource.kind} \`${resource.name}\` is ${was.tier} tier (${was.via}) and would read as ${now.tier} (${now.via})${opened.length > 0 ? `, which opens ${list(opened)} on it to an agent` : ''}`,
    },
  ];
}

const resourceOf = (key: string): { kind: TierResourceKind; name: string } => {
  const at = key.indexOf(':');
  return { kind: key.slice(0, at) as TierResourceKind, name: key.slice(at + 1) };
};

export interface PolicyRead {
  policy: PolicyTiers;
  locked: boolean;
}

// a text that no longer parses decides no act, so what replaces it is a person's to put in force
export function policyReadOf(text: { body: string; locked: boolean } | null): PolicyRead {
  if (!text) return { policy: {}, locked: false };
  const read = readTierPolicy(text.body);
  if (read.ok) return { policy: read.policy, locked: text.locked };
  const none = { read: 'refuse', write: 'refuse', configure: 'refuse' } as const;
  return {
    policy: {
      allows: { sandbox: none, development: none, staging: none, production: none },
    },
    locked: text.locked,
  };
}

export interface TierHoldings {
  environments: TierFacts['environments'];
  servers: readonly { name: string; environment: string }[];
}

// null holdings are many projects' (an org's text): each resource there is taken at its worst reading
export function policyLoosenings(
  was: PolicyRead,
  now: PolicyRead,
  holdings: TierHoldings | null,
): Loosening[] {
  const allows = {
    was: effectiveTierAllows(was.policy.allows),
    now: effectiveTierAllows(now.policy.allows),
  };
  const facts = (p: PolicyTiers) => ({
    environments: holdings?.environments ?? {},
    declared: p.declared ?? {},
  });
  const servers = new Map(holdings?.servers.map((s) => [s.name, s.environment]));
  const keys = new Set([
    ...Object.keys(was.policy.declared ?? {}),
    ...Object.keys(now.policy.declared ?? {}),
    ...Object.keys(holdings?.environments ?? {}).map((name) => `environment:${name}`),
  ]);
  const tiers = [...keys].flatMap((key) => {
    const resource = resourceOf(key);
    const serverEnvironment = resource.kind === 'server' ? servers.get(resource.name) : undefined;
    const asked: TierResource = {
      ...resource,
      ...(serverEnvironment === undefined ? {} : { serverEnvironment }),
    };
    const after: TierRead =
      holdings === null && now.policy.declared?.[key] === undefined
        ? { tier: 'sandbox', via: `${key} is no longer declared, and a project may hold it lower` }
        : tierOfResource(asked, facts(now.policy));
    return tierLoosened(
      resource,
      tierOfResource(asked, facts(was.policy)),
      after,
      allows,
      `/body/declared/${key}`,
    );
  });
  const unlocked: Loosening[] =
    holdings === null && was.locked && !now.locked
      ? [
          {
            path: '/locked',
            says: `\`${TIER_POLICY_SLUG}\` is locked here and would not be, so a project's own text would decide its tiers`,
          },
        ]
      : [];
  return [...allowsLoosened(allows.was, allows.now), ...tiers, ...unlocked];
}

const targetsOf = (name: string, declaration: EnvironmentDeclaration): string[] =>
  sitesOf({ name, declaration }).flatMap(({ binding, deployment }) => {
    if (binding !== null) return [`binding ${binding}`];
    const ops = 'mode' in deployment ? deployment.forgeOps : undefined;
    return ops ? [`forge-ops target ${ops.target}`] : [];
  });

export function documentLoosenings(
  was: Environments,
  now: Environments,
  policy: PolicyTiers,
): Loosening[] {
  const allowed = effectiveTierAllows(policy.allows);
  const allows = { was: allowed, now: allowed };
  const factsOf = (environments: Environments) => ({
    environments: Object.fromEntries(Object.entries(environments).map(([n, e]) => [n, e.tier])),
    declared: policy.declared ?? {},
  });
  const tierIn = (environments: Environments, name: string) =>
    tierOfResource({ kind: 'environment', name }, factsOf(environments));
  const isProduction = (environments: Environments, name: string) =>
    environments[name] !== undefined && tierIn(environments, name).tier === STRICTEST_TIER;
  const out: Loosening[] = [];
  const held = new Map<string, string>();
  for (const [name, before] of Object.entries(was)) {
    const after = now[name];
    const at = jsonPointer(['environments', name]);
    if (isProduction(was, name)) {
      for (const target of targetsOf(name, before)) held.set(target, name);
      if (after === undefined) {
        out.push({
          path: at,
          says: `environment \`${name}\` is production tier (${tierIn(was, name).via}) and would no longer be declared, so what it reaches could be declared again at a lower tier`,
        });
        continue;
      }
    }
    if (after === undefined) continue;
    out.push(
      ...tierLoosened(
        { kind: 'environment', name },
        tierIn(was, name),
        tierIn(now, name),
        allows,
        `${at}/tier`,
      ),
    );
  }
  for (const [target, name] of held) {
    const holders = Object.entries(now).filter(([n, e]) => targetsOf(n, e).includes(target));
    if (now[name] && isProduction(now, name) && !holders.some(([n]) => isProduction(now, n))) {
      out.push({
        path: jsonPointer(['environments', name, 'deployment']),
        says: `${target} is environment \`${name}\`'s, of production tier, and no production environment would hold it, so it could be declared again at a lower tier`,
      });
    }
    for (const [n] of holders) {
      if (isProduction(now, n)) continue;
      const before = was[n];
      if (before && !isProduction(was, n) && targetsOf(n, before).includes(target)) continue;
      if (n === name) continue;
      out.push({
        path: jsonPointer(['environments', n, 'deployment']),
        says: `${target} is environment \`${name}\`'s, of production tier, and environment \`${n}\`, of ${tierIn(now, n).tier} tier, would reach it`,
      });
    }
  }
  return out;
}

// never by the policy's declaration: another project on the machine reads the machine's own tier
export function serverLoosenings(
  name: string,
  was: string,
  now: string | null,
  allowed: TierAllows,
): Loosening[] {
  const read = (serverEnvironment: string) =>
    tierOfResource({ kind: 'server', name, serverEnvironment }, { environments: {}, declared: {} });
  const before = read(was);
  if (now === null) {
    if (before.tier !== STRICTEST_TIER) return [];
    return [
      {
        path: '/server',
        says: `server \`${name}\` is production tier (${before.via}) and would no longer be declared, so it could be declared again at a lower tier`,
      },
    ];
  }
  return tierLoosened(
    { kind: 'server', name },
    before,
    read(now),
    { was: allowed, now: allowed },
    '/environment',
  );
}

export function looseningRefusals(
  loosenings: readonly Loosening[],
  permission: 'project.admin' | 'org.admin' | 'instance admin',
  way: string,
): (Refusal & { code: 'TIER_LOOSENING_NEEDS_PERSON' })[] {
  return loosenings.map(({ path, says }) => ({
    code: 'TIER_LOOSENING_NEEDS_PERSON' as const,
    path,
    detail: `${says}. An agent's credential does not open what the project's tiers hold from it: a person signed in to Forge who holds ${permission} makes this change. ${way}`,
  }));
}

export async function agentDocumentRefusals(
  projectId: string,
  was: ProjectDocument,
  now: ProjectDocument,
) {
  const { policy } = await policyInForce(projectId);
  return looseningRefusals(
    documentLoosenings(was.environments, now.environments, policy),
    'project.admin',
    `To propose a tier, write it as \`environment:<name>\` under \`declared\` in the tier policy (PUT /api/projects/${projectId}/teaching/${TIER_POLICY_SLUG}): the text waits as a candidate until that person activates it.`,
  );
}
