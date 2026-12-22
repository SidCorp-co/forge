// @direct-test-of packages/core/src/project-config/tiers.ts
import { describe, expect, it, vi } from 'vitest';

const policy = vi.hoisted(() => ({ tiers: undefined as unknown }));
vi.mock('./service.js', () => ({
  readProjectConfig: async () => null,
  readPolicy: async () => ({ document: { tiers: policy.tiers } }),
}));

import { requireAgentTier } from './tiers.js';

const ask = (agency: string, kind: 'secret' | 'box', name: string, act: 'read' | 'configure') =>
  requireAgentTier('p', agency, { kind, name }, act, 'a person', 'ask one');

describe('an agent act on a secret or a box is held at its tier (ISS-2034)', () => {
  it('refuses an undeclared secret as the strictest tier, naming resource, tier, act and grantor', async () => {
    policy.tiers = undefined;
    await expect(ask('agent', 'secret', 'probe', 'configure')).rejects.toMatchObject({
      fallbackCode: 'TIER_ACT_EXCEEDS',
      refusals: [
        {
          detail: expect.stringMatching(
            /secret `probe` is production tier .*not declared.*`configure`.*a person may grant it/s,
          ),
        },
      ],
    });
  });

  it('lets an agent configure a secret declared sandbox, and refuses it in every tier the policy closes', async () => {
    policy.tiers = { declared: { 'secret:probe': 'sandbox' } };
    await expect(ask('agent', 'secret', 'probe', 'configure')).resolves.toBeUndefined();
    for (const tier of ['sandbox', 'development', 'staging', 'production']) {
      policy.tiers = {
        declared: { 'secret:probe': tier },
        allows: { [tier]: { configure: 'refuse' } },
      };
      await expect(ask('agent', 'secret', 'probe', 'configure')).rejects.toMatchObject({
        fallbackCode: 'TIER_ACT_EXCEEDS',
      });
    }
  });

  it('a person is never held here, and a box reads its mode as the name', async () => {
    policy.tiers = undefined;
    await expect(ask('human', 'secret', 'probe', 'configure')).resolves.toBeUndefined();
    await expect(ask('agent', 'box', 'browser', 'read')).resolves.toBeUndefined();
    policy.tiers = {
      declared: { 'box:browser': 'staging' },
      allows: { staging: { read: 'refuse' } },
    };
    await expect(ask('agent', 'box', 'browser', 'read')).rejects.toMatchObject({
      fallbackCode: 'TIER_ACT_EXCEEDS',
    });
  });
});
