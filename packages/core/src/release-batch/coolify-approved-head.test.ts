// @direct-test-of packages/core/src/release-batch/coolify-approved-head.ts
import { beforeEach, describe, expect, it, vi } from 'vitest';

const rows: unknown[][] = [];
vi.mock('../db/client.js', () => ({
  db: {
    update: () => ({ set: (v: unknown) => ({ where: async () => void updates.push(v) }) }),
    select: () => ({
      from: () => ({
        where: () => {
          const next = rows.shift() ?? [];
          return Object.assign(Promise.resolve(next), {
            orderBy: () => ({ limit: async () => next }),
            limit: async () => next,
          });
        },
      }),
    }),
  },
}));
const updates: unknown[] = [];
const own = vi.fn();
vi.mock('../integrations/source-host/index.js', () => ({ resolveSourceHost: async () => ({}) }));
vi.mock('./approved-head-descendant.js', () => ({
  ownReleaseDiff: (...a: unknown[]) => own(...a),
}));
const head = vi.fn();
vi.mock('./deploy-once.js', () => ({ deployCommitOf: (...a: unknown[]) => head(...a) }));
vi.mock('./change-request-roster.js', () => ({
  mergeStepsOf: (m: { mergeSteps?: unknown } | null) => m?.mergeSteps ?? null,
}));
vi.mock('./refuse.js', async () => {
  const { refuser } = await import('../lib/refusal.js');
  return { refuseRelease: refuser('RELEASE_REFUSED') };
});

import { type RefusalError, refusalCodeOf } from '../lib/refusal.js';
import { assertHeadIsApproved } from './coolify-approved-head.js';

const A = 'a'.repeat(40);
const B = 'b'.repeat(40);
const run = () => assertHeadIsApproved({ projectId: 'p', runId: 'r', bindingIds: ['bind'] });
// the guard reads the run's metadata, then its latest approval
const setup = (metadata: unknown, approval: unknown) => {
  rows.length = 0;
  rows.push([{ metadata }], approval ? [approval] : []);
};

beforeEach(() => {
  head.mockReset();
  own.mockReset();
  own.mockResolvedValue({
    own: false,
    why: "src/app.ts changed beyond the release's own changelog and version",
  });
  updates.length = 0;
});

describe('a release deploy after the branch moved past the approval', () => {
  it('is refused RELEASE_DEPLOY_HEAD_MOVED naming both commits and the way on, before anything is sent', async () => {
    setup(null, { decision: 'approved', commit: A });
    head.mockResolvedValue({ commit: B, why: null });
    const err = await run().catch((e) => e);
    expect(refusalCodeOf(err)).toBe('RELEASE_DEPLOY_HEAD_MOVED');
    const said = (err as RefusalError).message;
    expect(said).toContain('aaaaaaa');
    expect(said).toContain('bbbbbbb');
    expect(said).toContain('/approvals');
  });

  it('names why the head is no promotion of the approved commit', async () => {
    setup(null, { decision: 'approved', commit: A });
    head.mockResolvedValue({ commit: B, why: null });
    const err = await run().catch((e) => e);
    expect((err as RefusalError).message).toContain('src/app.ts changed beyond');
    expect(updates).toEqual([]);
  });

  it("goes on where the head is the approved commit plus the release's own promotion, and records both commits", async () => {
    setup(null, { id: 'ap1', decision: 'approved', commit: A, note: null });
    head.mockResolvedValue({ commit: B, why: null });
    own.mockResolvedValue({ own: true, files: ['CHANGELOG.md', 'package.json'] });
    await expect(run()).resolves.toBeUndefined();
    const note = (updates[0] as { note: string }).note;
    expect(note).toContain(A);
    expect(note).toContain(B);
  });

  it('passes where the head is the approved commit', async () => {
    setup(null, { decision: 'approved', commit: A.toUpperCase() });
    head.mockResolvedValue({ commit: A, why: null });
    await expect(run()).resolves.toBeUndefined();
  });

  it('refuses a head that cannot be read by name, never accepting it as approved (ISS-2208)', async () => {
    setup(null, { decision: 'approved', commit: A });
    head.mockResolvedValue({
      commit: null,
      why: 'no branch is declared for this binding to deploy',
    });
    const err = await run().catch((e) => e);
    expect(refusalCodeOf(err)).toBe('RELEASE_DEPLOY_HEAD_UNKNOWN');
    expect((err as RefusalError).message).toContain('no branch is declared');
    expect((err as RefusalError).message).toContain('bind');
  });

  it('leaves an unapproved run and a change-request release to their own gates', async () => {
    setup(null, { decision: null, commit: A });
    head.mockResolvedValue({ commit: B, why: null });
    await expect(run()).resolves.toBeUndefined();
    setup({ mergeSteps: [{ headSha: A }] }, { decision: 'approved', commit: A });
    await expect(run()).resolves.toBeUndefined();
  });
});
