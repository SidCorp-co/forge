// The tier a sign-in secret and a testing profile take (ISS-2321 c7, c8, c14): the strictest of the
// environments that sign in through them, never the secret's own name, which no project declares.

import {
  RESOURCE_TIERS,
  type ResourceTier,
  STRICTEST_TIER,
  TIER_BOUNDARY,
  TIER_POLICY_SLUG,
  type TierReach,
  tierOfResource,
} from '@forge/contracts/tiers';
import { RefusalError } from '../lib/refusal.js';
import { environmentsOf } from './promotion-path.js';
import { credentialRefs, listTestingProfiles, readProjectConfig } from './service.js';
import { readTierFacts } from './tiers.js';

export interface SignInTier {
  tier: ResourceTier;
  reach: TierReach;
  /** Each environment the tier was read from, with its own tier and why. */
  environments: { name: string; tier: ResourceTier; via: string }[];
}

/** A profile as a write would leave it: its id and every ref it names. */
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

async function tierOver(projectId: string, names: string[]): Promise<SignInTier> {
  const facts = await readTierFacts(projectId);
  const environments = [...new Set(names)].sort().map((name) => ({
    name,
    ...tierOfResource({ kind: 'secret', name }, facts),
  }));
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

/** A stored secret's tier: the strictest environment whose testing profile names it (c7). */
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
  return tierOver(projectId, names);
}

/** A testing profile's tier: the strictest environment that signs in through it (c14). */
export async function profileSignInTier(projectId: string, profileId: string): Promise<SignInTier> {
  return tierOver(projectId, (await profileUsers(projectId)).get(profileId) ?? []);
}

function whereSaid(read: SignInTier, none: string): string {
  if (read.environments.length === 0) return `${none}, so it reads as the strictest tier`;
  return read.environments.map((e) => `\`${e.name}\` (${e.tier}: ${e.via})`).join(', ');
}

/** The one tier-policy line that opens configuring for this tier, or null where the boundary holds it. */
function openingLine(projectId: string, tier: ResourceTier): string {
  if (TIER_BOUNDARY[tier].configure !== 'allow') {
    return `No policy line opens configuring on the ${tier} tier to an agent: the boundary core holds keeps it a person's, so a person makes this same call.`;
  }
  return `The one policy line that opens it: \`"allows": { "${tier}": { "configure": "allow" } }\` in the \`${TIER_POLICY_SLUG}\` text (PUT /api/projects/${projectId}/teaching/${TIER_POLICY_SLUG}), activated by a person holding project.admin; until then a person makes this same call.`;
}

/**
 * The refusal of an agent's act on a sign-in its tier does not open (c8): the environments and their
 * real tier, who may make or allow it, and the line that opens it; null where the tier allows it.
 */
export function signInTierRefusal(input: {
  projectId: string;
  read: SignInTier;
  /** What is acted on: `secret://test/stg-admin`, `testing profile \`stg\``. */
  what: string;
  /** Said where no environment signs in through it. */
  none: string;
  act: string;
  grantors: string;
}): RefusalError | null {
  const { projectId, read, what, none, act, grantors } = input;
  if (read.reach === 'allow') return null;
  const detail = `${what} takes the tier of the environments that sign in through it: ${whereSaid(read, none)}. It is ${read.tier} tier, where this project's policy lets an agent configure as \`${read.reach}\`, so ${act} waits for a person: ${grantors} may make it. ${openingLine(projectId, read.tier)} Nothing was written.`;
  return new RefusalError(
    [{ code: 'TIER_ACT_EXCEEDS', path: '/secret', detail }],
    'TIER_ACT_EXCEEDS',
  );
}
