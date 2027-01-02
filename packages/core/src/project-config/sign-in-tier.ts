// ISS-2321 c7, c8, c14: a sign-in takes the strictest tier of its environments and its `secret:<name>` line.

import { parseSecretRef } from '@forge/contracts/project-config';
import {
  RESOURCE_TIERS,
  type ResourceTier,
  STRICTEST_TIER,
  TIER_POLICY_SLUG,
  type TierReach,
  tierOfResource,
} from '@forge/contracts/tiers';
import { RefusalError } from '../lib/refusal.js';
import { recordProductionAct } from './production-acts.js';
import { environmentsOf } from './promotion-path.js';
import { credentialRefs, listTestingProfiles, readProjectConfig } from './service.js';
import { approvalDetail, approvalFor, keepHeldAct } from './tier-approvals.js';
import { readTierFacts } from './tiers.js';

export interface SignInTier {
  tier: ResourceTier;
  reach: TierReach;
  environments: { name: string; tier: ResourceTier; via: string }[];
}

export interface ProfileDraft {
  id: string;
  refs: string[];
}

async function profileUsers(projectId: string): Promise<Map<string, string[]>> {
  const held = await readProjectConfig(projectId);
  const out = new Map<string, string[]>();
  for (const { name, declaration } of held ? environmentsOf(held.document) : []) {
    if (!declaration.testing) continue;
    out.set(declaration.testing, [...(out.get(declaration.testing) ?? []), name]);
  }
  return out;
}

async function tierOver(projectId: string, names: string[], ref?: string): Promise<SignInTier> {
  const facts = await readTierFacts(projectId);
  const environments = [...new Set(names)].sort().map((name) => ({
    name,
    ...tierOfResource({ kind: 'environment', name }, facts),
  }));
  const secret = ref === undefined ? null : parseSecretRef(ref);
  const line = secret === null ? undefined : `secret:${secret.name}`;
  const declared =
    line === undefined ? undefined : facts.declared[line as keyof typeof facts.declared];
  if (line !== undefined && declared !== undefined) {
    environments.push({ name: line, tier: declared, via: 'declared in the tier policy' });
  }
  const tier = environments.reduce<ResourceTier | null>(
    (worst, e) =>
      worst === null || RESOURCE_TIERS.indexOf(e.tier) > RESOURCE_TIERS.indexOf(worst)
        ? e.tier
        : worst,
    null,
  );
  const read = tier ?? STRICTEST_TIER;
  return { tier: read, reach: facts.allows[read].configure, environments };
}

export async function secretSignInTier(
  projectId: string,
  ref: string,
  draft?: ProfileDraft,
): Promise<SignInTier> {
  const users = await profileUsers(projectId);
  const naming = (await listTestingProfiles(projectId))
    .filter((p) => p.profileId !== draft?.id)
    .map((p) => ({ id: p.profileId, refs: credentialRefs(p.document).map((r) => r.ref) }));
  if (draft) naming.push(draft);
  const names = naming.filter((p) => p.refs.includes(ref)).flatMap((p) => users.get(p.id) ?? []);
  return tierOver(projectId, names, ref);
}

export async function profileSignInTier(projectId: string, profileId: string): Promise<SignInTier> {
  return tierOver(projectId, (await profileUsers(projectId)).get(profileId) ?? []);
}

function whereSaid(read: SignInTier, none: string): string {
  if (read.environments.length === 0) return `${none}, so it reads as the strictest tier`;
  return read.environments.map((e) => `\`${e.name}\` (${e.tier}: ${e.via})`).join(', ');
}

function openingLine(
  projectId: string,
  tier: ResourceTier,
  { kind, name }: { kind: string; name: string },
): string {
  return `Core forces no approval on any tier; this project's own \`${TIER_POLICY_SLUG}\` text chooses \`approval\` on ${tier}. Ask the person in the room for their word naming \`${name}\`, record it with POST /api/projects/${projectId}/support/tier-approvals { rid, thread, message, act: "configure", resource: { kind: "${kind}", name: "${name}" } }, then make this same call, recorded with their word; never send them to a page.`;
}

export function signInTierRefusal(input: {
  projectId: string;
  read: SignInTier;
  what: string;
  none: string;
  act: string;
  grantors: string;
  resource?: { kind: string; name: string };
}): RefusalError | null {
  const { projectId, read, what, none, act, grantors } = input;
  const resource = input.resource ?? { kind: 'secret', name: what };
  if (read.reach === 'allow') return null;
  const detail = `${what} takes the strictest tier of the environments that sign in through it and of a \`secret:<name>\` line the tier policy declares for it: ${whereSaid(read, none)}. It is ${read.tier} tier, where this project's policy lets an agent configure as \`${read.reach}\`, so ${act} takes the word of ${grantors}. ${openingLine(projectId, read.tier, resource)} Nothing was written.`;
  return new RefusalError(
    [{ code: 'TIER_ACT_EXCEEDS', path: '/secret', detail }],
    'TIER_ACT_EXCEEDS',
  );
}

export async function admitSignInAct(
  input: Parameters<typeof signInTierRefusal>[0] & {
    agency: 'human' | 'agent';
    door: string;
    resource: { kind: string; name: string };
    ref?: string;
  },
): Promise<void> {
  const refused = signInTierRefusal(input);
  const resources = [input.resource, input.ref ? { kind: 'secret', name: input.ref } : null];
  const word = refused ? await approvalFor(input.projectId, resources, 'configure') : null;
  if (refused && !word) {
    if (input.read.reach === 'approval') {
      await keepHeldAct(input.projectId, 'configure', resources, input.door);
    }
    throw refused;
  }
  await recordProductionAct({
    projectId: input.projectId,
    tier: input.read.tier,
    act: 'configure',
    door: input.door,
    resource: input.resource,
    agency: input.agency,
    detail: { ...(input.ref ? { ref: input.ref } : {}), ...(word ? approvalDetail(word) : {}) },
  });
}
