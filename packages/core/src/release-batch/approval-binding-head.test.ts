// @direct-test-of packages/core/src/release-batch/approval-binding-head.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

let metadata: unknown = null;
vi.mock('../db/client.js', () => ({
  db: {
    select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ metadata }] }) }) }),
  },
}));
const compare = vi.fn();
vi.mock('../integrations/source-host/index.js', () => ({
  resolveSourceHost: async () => ({ compareFiles: (...a: unknown[]) => compare(...a) }),
}));
const head = vi.fn();
vi.mock('./deploy-once.js', () => ({ deployCommitOf: (...a: unknown[]) => head(...a) }));
vi.mock('./change-request-roster.js', () => ({
  mergeStepsOf: (m: { mergeSteps?: unknown } | null) => m?.mergeSteps ?? null,
}));
const document = {
  environments: {
    production: { tier: 'production', deployment: { binding: 'web' } },
    staging: { tier: 'staging', deployment: { binding: 'stg' } },
  },
};
vi.mock('../project-config/index.js', async () => {
  const real = await vi.importActual<typeof import('../project-config/promotion-path.js')>(
    '../project-config/promotion-path.js',
  );
  return {
    bindingOf: real.bindingOf,
    deployedPlacesOf: real.deployedPlacesOf,
    environmentsOf: real.environmentsOf,
    readProjectDocument: async () => ({ document }),
  };
});
vi.mock('./refuse.js', async () => {
  const { refuser } = await import('../lib/refusal.js');
  return { refuseRelease: refuser('RELEASE_REFUSED') };
});

import { type RefusalError, refusalCodeOf } from '../lib/refusal.js';
import { assertApprovalNamesBindingHead } from './approval-binding-head.js';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const ask = (commit: string) =>
  assertApprovalNamesBindingHead({ projectId: 'p', runId: 'r', commit });

beforeEach(() => {
  metadata = null;
  head.mockReset();
  compare.mockReset();
});

describe('an approval names a commit the production binding can reach', () => {
  it('passes the head of the branch the production binding builds, reading only that binding', async () => {
    head.mockResolvedValue({ commit: A, why: null });
    await expect(ask(A.toUpperCase())).resolves.toBeUndefined();
    expect(head).toHaveBeenCalledTimes(1);
    expect(head).toHaveBeenCalledWith('p', 'web');
  });

  it('passes a commit ahead of that head: work the promotion merge has not carried yet', async () => {
    head.mockResolvedValue({ commit: A, why: null });
    compare.mockResolvedValue({ status: 'ahead', files: [], changes: [] });
    await expect(ask(B)).resolves.toBeUndefined();
    expect(compare).toHaveBeenCalledWith(A, B);
  });

  it('refuses a commit the binding head is ahead of or diverged from, naming both and the way on', async () => {
    head.mockResolvedValue({ commit: A, why: null });
    compare.mockResolvedValue({ status: 'behind', files: [], changes: [] });
    const err = await ask(B).catch((e) => e);
    expect(refusalCodeOf(err)).toBe('RELEASE_APPROVAL_COMMIT_NOT_HEAD');
    const said = (err as RefusalError).message;
    expect(said).toContain('bbbbbbb');
    expect(said).toContain('aaaaaaa');
    expect(said).toContain('web');
    expect(said).toContain('Nothing was recorded');
  });

  it('refuses where the head cannot be read, never storing the claim', async () => {
    head.mockResolvedValue({
      commit: null,
      why: 'no branch is declared for this binding to deploy',
    });
    const err = await ask(A).catch((e) => e);
    expect(refusalCodeOf(err)).toBe('RELEASE_DEPLOY_HEAD_UNKNOWN');
  });

  it('refuses where the comparison itself fails', async () => {
    head.mockResolvedValue({ commit: A, why: null });
    compare.mockResolvedValue({ why: 'host down' });
    const err = await ask(B).catch((e) => e);
    expect(refusalCodeOf(err)).toBe('RELEASE_APPROVAL_COMMIT_NOT_HEAD');
    expect((err as RefusalError).message).toContain('host down');
  });

  it('leaves a release that merges change requests alone: its commit is a request head no branch holds', async () => {
    metadata = { mergeSteps: [{ headSha: B }] };
    await expect(ask(B)).resolves.toBeUndefined();
    expect(head).not.toHaveBeenCalled();
  });
});
