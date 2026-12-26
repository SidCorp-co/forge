/**
 * ISS-1986 (epod v1.144.0, 2026-12-20): a project deployed outside Forge had no door that makes the
 * release tag its server door's deploy reads, so the first deploy failed on `tag 'v1.144.0' khong ton
 * tai` and the tag was pushed by hand. `POST /projects/:id/release-tags` creates it on a landed commit
 * through the source host binding, or verifies the one standing, and refuses by name a version that is
 * not this release's, a commit that has not landed, and a project whose production Forge deploys.
 * Against real Postgres with the source host planted as a map of tags.
 *
 * @direct-test-of packages/core/src/release-batch/release-tag-door.ts
 * @direct-test-of packages/core/src/release-batch/routes.ts
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../helpers/api.js';
import {
  BRANCH,
  closableIssue,
  F4,
  refusalsOf,
  seedLandedWorld,
  world,
} from '../helpers/landed-world.js';
import { seedProjectDocument } from '../helpers/release-world.js';

const LANDED = 'a1'.repeat(20);
const UNLANDED = 'b2'.repeat(20);
const OTHER = 'c3'.repeat(20);

const host = vi.hoisted(() => ({
  tags: new Map<string, string>(),
  landed: new Set<string>(),
  failTag: false,
}));

vi.mock('../../src/integrations/source-host/resolve.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/integrations/source-host/resolve.js')>()),
  resolveSourceHost: async () => ({
    provider: 'gitlab',
    fullName: 'acme/epod',
    host: 'gitlab.example.test',
    branchContains: async (_branch: string, sha: string) => host.landed.has(sha),
    tagCommit: async ({ name, sha }: { name: string; sha: string }) => {
      if (host.failTag) throw new Error('GitLab answered HTTP 502');
      const held = host.tags.get(name);
      if (held === undefined) {
        host.tags.set(name, sha);
        return { kind: 'created', name, sha };
      }
      return { kind: held === sha ? 'present' : 'conflict', name, sha: held };
    },
  }),
}));

async function production(deployment: Record<string, unknown>) {
  await seedProjectDocument(world.projectId, world.ownerId, {
    defaultBranch: BRANCH,
    environments: {
      production: { tier: 'production', deploysFrom: BRANCH, deployment: deployment as never },
    },
    extra: { delivery: { verdictsRequired: false } } as never,
  });
}

const tag = (body: Record<string, unknown>) =>
  api(world.token, 'POST', `/api/projects/${world.projectId}/release-tags`, body);
const codes = (body: unknown) => refusalsOf(body).map((r) => r.code);

/** A refused value's way through says to correct it and send again, never to cut (ISS-1986 c2). */
function expectCorrectAndResend(body: unknown, names: string): void {
  const way = refusalsOf(body)
    .map((r) => r.detail ?? '')
    .join(' ');
  expect(way).toContain('Way through: correct');
  expect(way).toContain(names);
  expect(way).not.toContain('release-batches');
}

beforeEach(async () => {
  await seedLandedWorld();
  host.tags.clear();
  host.landed = new Set([LANDED, OTHER]);
  host.failTag = false;
  await production({ mode: 'external', target: 'epod-deploy' });
});

describe('the release tag door of a project deployed outside Forge (ISS-1986)', () => {
  it('makes the tag the deploy reads where it is missing, on a landed commit', async () => {
    expect(host.tags.has('v1.144.0')).toBe(false);
    const res = await tag({ version: '1.144.0', commit: LANDED });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ name: 'v1.144.0', commit: LANDED, state: 'created' });
    expect(host.tags.get('v1.144.0')).toBe(LANDED);
  });

  it('verifies a tag already standing on that commit, and takes `v1.144.0` as `1.144.0`', async () => {
    await tag({ version: '1.144.0', commit: LANDED });
    const again = await tag({ version: 'v1.144.0', commit: LANDED });
    expect(again.status, JSON.stringify(again.body)).toBe(201);
    expect(again.body).toMatchObject({ state: 'present', version: '1.144.0' });
  });

  it('refuses a tag standing on another commit, naming it, and never moves it', async () => {
    await tag({ version: '1.144.0', commit: LANDED });
    const res = await tag({ version: '1.144.0', commit: OTHER });
    expect(res.status).toBe(409);
    expect(codes(res.body)).toContain('RELEASE_TAG_CONFLICT');
    expect(JSON.stringify(res.body)).toContain(LANDED);
    expect(host.tags.get('v1.144.0')).toBe(LANDED);
  });

  it('refuses a commit that has not landed, and makes no tag', async () => {
    const res = await tag({ version: '1.144.0', commit: UNLANDED });
    expect(codes(res.body)).toContain('RELEASE_TAG_COMMIT_NOT_LANDED');
    expect(host.tags.size).toBe(0);
  });

  it('refuses a commit that is no whole sha, and a version that is no version, by shape', async () => {
    const short = await tag({ version: '1.144.0', commit: 'a1b2c3d' });
    expect(codes(short.body)).toContain('RELEASE_TAG_COMMIT_SHAPE');
    const named = await tag({ version: 'next', commit: LANDED });
    expect(codes(named.body)).toContain('RELEASE_VERSION_SHAPE');
    expect(host.tags.size).toBe(0);
    // ISS-1986 c2: the way is to correct the value and send again, never the cut this project cannot use
    expectCorrectAndResend(short.body, '`commit`');
    expectCorrectAndResend(named.body, '`version`');
  });

  it('refuses a version that is not this release: one on record, and one behind the highest claimed', async () => {
    const issue = await closableIssue(1, F4);
    const rec = await api(world.token, 'POST', `/api/projects/${world.projectId}/release-records`, {
      issueIds: [issue],
      version: '1.143.0',
      account: 'epod-deploy shipped tag v1.143.0 to production; I watched it serve.',
    });
    expect(rec.status, JSON.stringify(rec.body)).toBe(201);
    const worn = await tag({ version: '1.143.0', commit: LANDED });
    expect(codes(worn.body)).toContain('RELEASE_TAG_VERSION_WORN');
    const behind = await tag({ version: '1.142.0', commit: LANDED });
    expect(codes(behind.body)).toContain('RELEASE_TAG_VERSION_BEHIND');
    expect(host.tags.size).toBe(0);
    expectCorrectAndResend(worn.body, 'release-tags again');
    expectCorrectAndResend(behind.body, 'release-tags again');
    expect((await tag({ version: '1.144.0', commit: LANDED })).status).toBe(201);
  });

  it('refuses a project with no production deployed outside Forge, naming the door it uses', async () => {
    await seedProjectDocument(world.projectId, world.ownerId, {
      defaultBranch: BRANCH,
      environments: {},
    });
    const res = await tag({ version: '1.144.0', commit: LANDED });
    expect(codes(res.body)).toContain('RELEASE_TAG_NOT_DEPLOYED_OUTSIDE');
    expect(host.tags.size).toBe(0);
  });

  it('is named where RELEASE_DEPLOYED_OUTSIDE is refused', async () => {
    const issue = await closableIssue(2, F4);
    const cut = await api(world.token, 'POST', `/api/projects/${world.projectId}/release-batches`, {
      issueIds: [issue],
    });
    expect(codes(cut.body)).toContain('RELEASE_DEPLOYED_OUTSIDE');
    expect(JSON.stringify(cut.body)).toContain('release-tags');
  });
});
