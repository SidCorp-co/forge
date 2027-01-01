// @direct-test-of packages/core/src/project-config/sign-in-tier.ts
// A tier policy's `secret:<name>` line stays one input to the strictest-tier rule (ISS-2321, b119 fold).
import { effectiveTierAllows, type TierFacts } from '@forge/contracts/tiers';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const world = vi.hoisted(() => ({
  environments: {} as Record<string, { tier: string; testing?: string }>,
  profiles: [] as { profileId: string; refs: string[] }[],
  declared: {} as Record<string, string>,
  allows: undefined as Parameters<typeof effectiveTierAllows>[0],
}));

vi.mock('./service.js', () => ({
  readProjectConfig: async () => ({ document: { environments: world.environments } }),
  listTestingProfiles: async () =>
    world.profiles.map((p) => ({ profileId: p.profileId, document: { refs: p.refs } })),
  credentialRefs: (doc: { refs: string[] }) => doc.refs.map((ref) => ({ path: '', ref })),
}));
vi.mock('./tiers.js', () => ({
  readTierFacts: async (): Promise<TierFacts> => ({
    environments: Object.fromEntries(
      Object.entries(world.environments).map(([name, e]) => [name, e.tier]),
    ),
    declared: world.declared as TierFacts['declared'],
    allows: effectiveTierAllows(world.allows),
  }),
}));

import { secretSignInTier, signInTierRefusal } from './sign-in-tier.js';

const KEY = 'secret://room/deploy-key';

beforeEach(() => {
  world.environments = {};
  world.profiles = [];
  world.declared = {};
  world.allows = undefined;
});

describe('a secret declared by name in the tier policy', () => {
  it('reads that line where no environment signs in through it', async () => {
    world.declared = { 'secret:deploy-key': 'sandbox' };
    const read = await secretSignInTier('p', KEY);
    expect(read.tier).toBe('sandbox');
    expect(read.reach).toBe('allow');
  });

  it('never loosens the tier of an environment that signs in through it', async () => {
    world.environments = { stg: { tier: 'staging', testing: 'qa' } };
    world.profiles = [{ profileId: 'qa', refs: [KEY] }];
    world.declared = { 'secret:deploy-key': 'sandbox' };
    expect((await secretSignInTier('p', KEY)).reach).toBe('allow');
    world.allows = { staging: { configure: 'approval' } };
    const read = await secretSignInTier('p', KEY);
    expect(read.tier).toBe('staging');
    const refusal = signInTierRefusal({
      projectId: 'p',
      read,
      what: KEY,
      none: 'none',
      act: 'writing it',
      grantors: 'an admin',
    });
    expect(refusal?.refusals[0]?.detail).toContain('`secret:deploy-key` (sandbox');
  });

  it('raises it past the environments when declared stricter', async () => {
    world.environments = { dev: { tier: 'dev', testing: 'qa' } };
    world.profiles = [{ profileId: 'qa', refs: [KEY] }];
    world.declared = { 'secret:deploy-key': 'production' };
    expect((await secretSignInTier('p', KEY)).tier).toBe('production');
  });
});

describe('an environment signing in through a secret', () => {
  it('is read by its own tier-policy line, never by a secret line that shares its name', async () => {
    world.environments = { live: { tier: 'production', testing: 'qa' } };
    world.profiles = [{ profileId: 'qa', refs: [KEY] }];
    world.declared = { 'secret:live': 'sandbox' };
    expect((await secretSignInTier('p', KEY)).tier).toBe('production');
    world.environments = { stg: { tier: 'staging', testing: 'qa' } };
    world.declared = { 'environment:stg': 'production' };
    expect((await secretSignInTier('p', KEY)).tier).toBe('production');
  });
});
