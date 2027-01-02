// @direct-test-of packages/core/src/project-config/tiers.ts
import { describe, expect, it, vi } from 'vitest';

const policy = vi.hoisted(() => ({ tiers: undefined as unknown }));
vi.mock('./service.js', () => ({ readProjectConfig: async () => null }));
vi.mock('./production-acts.js', () => ({ recordProductionAct: async () => true }));
vi.mock('./tier-approvals.js', () => ({
  approvalFor: async () => null,
  approvalDetail: () => ({}),
  keepHeldAct: async () => null,
}));
vi.mock('./ports.js', () => ({
  projectConfigPorts: () => ({
    tierPolicyInForce: async () =>
      policy.tiers && {
        body: JSON.stringify(policy.tiers),
        from: 'project',
        snapshotId: 's',
        version: 1,
      },
  }),
}));

import { boxWriteTier, requireAgentTier } from './tiers.js';

const ask = (agency: string, name: string, act: 'read' | 'configure') =>
  requireAgentTier('p', agency, { kind: 'secret', name }, act, 'a person', 'ask one');

describe('an agent act on a secret is held at its tier (ISS-2034)', () => {
  it('lets an agent configure an undeclared secret, the strictest tier, where no policy chooses approval (ISS-2418)', async () => {
    policy.tiers = undefined;
    await expect(ask('agent', 'probe', 'configure')).resolves.toBeUndefined();
  });

  it("refuses it where the project's own policy chooses approval, naming resource, tier, act and grantor", async () => {
    policy.tiers = { allows: { production: { configure: 'approval' } } };
    await expect(ask('agent', 'probe', 'configure')).rejects.toMatchObject({
      fallbackCode: 'TIER_ACT_EXCEEDS',
      refusals: [
        {
          detail: expect.stringMatching(
            /secret `probe` is production tier .*not declared.*`configure`.*takes a person's word only because this project's own tier policy chooses `approval`.*nothing was written or queued: ask a person in the room for their word naming `probe`, record it with POST \/api\/projects\/:id\/support\/tier-approvals .*never send them to a page.*GET \/api\/projects\/:id\/tiers/s,
          ),
        },
      ],
    });
  });

  it('names a binding with no environment as such, says nothing waits, and links a read every project answers', async () => {
    policy.tiers = { allows: { production: { configure: 'approval' } } };
    const refused = await requireAgentTier(
      'p',
      'agent',
      {
        kind: 'environment',
        name: null,
        unnamed: 'this Coolify binding, which names no environment,',
      },
      'configure',
      'a project admin who is a person',
    ).catch((e: { refusals: { detail: string }[] }) => e.refusals[0]?.detail ?? '');
    expect(refused).toMatch(
      /^this Coolify binding, which names no environment, is production tier/,
    );
    expect(refused).not.toContain('every environment');
    expect(refused).not.toMatch(/may grant it/);
    expect(refused).toContain('GET /api/projects/:id/tiers');
    expect(refused).not.toContain('/teaching/tier-policy)');
  });

  it('lets an agent configure a secret declared sandbox, and refuses it in every tier the policy closes', async () => {
    policy.tiers = { declared: { 'secret:probe': 'sandbox' } };
    await expect(ask('agent', 'probe', 'configure')).resolves.toBeUndefined();
    const tiers = ['sandbox', 'development', 'staging', 'production'];
    for (const [i, tier] of tiers.entries()) {
      policy.tiers = {
        declared: { 'secret:probe': tier },
        allows: Object.fromEntries(tiers.slice(i).map((t) => [t, { configure: 'refuse' }])),
      };
      await expect(ask('agent', 'probe', 'configure')).rejects.toMatchObject({
        fallbackCode: 'TIER_ACT_EXCEEDS',
      });
    }
  });

  it('a person is never held here', async () => {
    policy.tiers = undefined;
    await expect(ask('human', 'probe', 'configure')).resolves.toBeUndefined();
  });
});

describe('the tier of the box an agent writes on, read and never held (ISS-2034)', () => {
  it('is development where no policy declares the mode, or the policy no longer reads', async () => {
    policy.tiers = undefined;
    expect(await boxWriteTier('p', 'browser')).toMatchObject({
      declared: false,
      tier: 'development',
      reach: 'allow',
    });
    policy.tiers = { declared: { 'box:browser': 'nowhere' } };
    expect(await boxWriteTier('p', 'browser')).toMatchObject({
      declared: false,
      tier: 'development',
      via: expect.stringContaining('does not read as a policy'),
    });
  });

  it('is the declared tier with what it lets an agent do there', async () => {
    policy.tiers = { declared: { 'box:browser': 'production' } };
    expect(await boxWriteTier('p', 'browser')).toMatchObject({
      declared: true,
      tier: 'production',
      reach: 'allow',
    });
    policy.tiers = {
      declared: { 'box:browser': 'production' },
      allows: { production: { write: 'approval' } },
    };
    expect(await boxWriteTier('p', 'browser')).toMatchObject({ reach: 'approval' });
  });
});
