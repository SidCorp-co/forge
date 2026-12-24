// @direct-test-of packages/core/src/release-batch/deploy-once.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const doc = vi.fn();
const branchHead = vi.fn();
vi.mock('../project-config/index.js', async () => {
  const p = await import('../project-config/promotion-path.js');
  return {
    bindingOf: p.bindingOf,
    environmentsOf: p.environmentsOf,
    deployedPlacesOf: p.deployedPlacesOf,
    readProjectDocument: (...a: unknown[]) => doc(...a),
  };
});
vi.mock('../integrations/source-host/index.js', () => ({
  resolveSourceHost: async () => ({ branchHead: (b: string) => branchHead(b) }),
}));
vi.mock('../integrations/deploy/index.js', () => ({ sentDeploysOf: async () => [] }));
vi.mock('../lib/people.js', () => ({ userNames: async () => new Map() }));
vi.mock('../pipeline/index.js', () => ({ readDeployHolds: async () => ({}) }));

import { refusalCodeOf } from '../lib/refusal.js';
import { deployCommitOf } from './deploy-once.js';

const WEB = '11111111-1111-4111-8111-111111111111';
const API = '22222222-2222-4222-8222-222222222222';
const STAGING_HEAD = 'cd6c95cf8'.padEnd(40, '0');
const MASTER_HEAD = 'fe7106727'.padEnd(40, '0');

// the sidpeak shape: default branch staging; production deploys from master, its api as the
// environment's own deployment and its web frontend as a sites[] entry
const document = (production: Record<string, unknown>, source: unknown = undefined) => ({
  source: source ?? {
    type: 'git',
    git: { defaultBranch: 'staging', branches: ['staging', 'master'] },
  },
  environments: {
    staging: {
      tier: 'staging',
      deploysFrom: 'staging',
      deployment: { binding: API, trigger: 'manual' },
    },
    production,
  },
});
const withDoc = (d: unknown) => doc.mockResolvedValue({ document: d });

beforeEach(() => {
  doc.mockReset();
  branchHead.mockReset();
  branchHead.mockImplementation(async (b: string) => (b === 'master' ? MASTER_HEAD : STAGING_HEAD));
});

describe('the commit a sites[] binding deploys', () => {
  it('is the head of the branch its environment builds, never the default branch', async () => {
    withDoc(
      document({
        tier: 'production',
        deploysFrom: 'master',
        deployment: { mode: 'external' },
        sites: [{ name: 'web', deployment: { binding: WEB, trigger: 'manual' } }],
      }),
    );
    expect(await deployCommitOf('p', WEB)).toEqual({ commit: MASTER_HEAD, why: null });
    expect(branchHead).toHaveBeenCalledWith('master');
    expect(branchHead).not.toHaveBeenCalledWith('staging');
  });

  it('refuses by name where its environment declares no deploysFrom', async () => {
    withDoc(
      document({
        tier: 'production',
        deployment: { mode: 'external' },
        sites: [{ name: 'web', deployment: { binding: WEB, trigger: 'manual' } }],
      }),
    );
    const err = await deployCommitOf('p', WEB).catch((e) => e);
    expect(refusalCodeOf(err)).toBe('DEPLOYS_FROM_MISSING');
    expect(String(err.message)).toContain(WEB);
    expect(branchHead).not.toHaveBeenCalled();
  });

  it('refuses by name a binding no environment or site declares', async () => {
    withDoc(
      document({ tier: 'production', deploysFrom: 'master', deployment: { mode: 'external' } }),
    );
    const err = await deployCommitOf('p', WEB).catch((e) => e);
    expect(refusalCodeOf(err)).toBe('BINDING_NOT_FOUND');
    expect(branchHead).not.toHaveBeenCalled();
  });

  it('is unread with its reason where the project has no git source to name a branch', async () => {
    withDoc(
      document(
        { tier: 'production', deployment: { binding: WEB, trigger: 'manual' } },
        { type: 'none' },
      ),
    );
    expect(await deployCommitOf('p', WEB)).toEqual({
      commit: null,
      why: 'no branch is declared for this binding to deploy',
    });
  });

  it('still reads an environment binding on its own deploysFrom', async () => {
    withDoc(
      document({ tier: 'production', deploysFrom: 'master', deployment: { mode: 'external' } }),
    );
    expect((await deployCommitOf('p', API)).commit).toBe(STAGING_HEAD);
  });
});
