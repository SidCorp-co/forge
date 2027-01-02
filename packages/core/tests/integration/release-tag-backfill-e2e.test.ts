/**
 * REQ-169 (ISS-2428, FB-1850): galewshot shipped 0.16.1 through a Forge cut before its source host
 * was bound, so no v0.16.1 tag was written, and once bound `POST /release-tags` refused it
 * RELEASE_TAG_NOT_DEPLOYED_OUTSIDE. The door now backfills the tag of a release Forge recorded as
 * shipped, at its recorded commit, through the binding, and records who did it on the release. The
 * source host is a stand-in map of tags and commits: no tag is written to a real repository.
 *
 * @direct-test-of packages/core/src/release-batch/release-tag-backfill.ts
 * @direct-test-of packages/core/src/release-batch/release-tag-door.ts
 */

import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api, userToken } from '../helpers/api.js';
import { createTestProject, createTestUser, rows, truncateAll } from '../helpers/factories.js';
import { declareProductionDocument, releaseWorld } from '../helpers/release-world.js';

const SHIPPED = 'a1'.repeat(20);
const OTHER = 'c3'.repeat(20);
const MISSING = 'd4'.repeat(20);

const host = vi.hoisted(() => ({
  tags: new Map<string, string>(),
  commits: new Set<string>(),
}));

vi.mock('../../src/integrations/source-host/resolve.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/integrations/source-host/resolve.js')>()),
  resolveSourceHost: async () => ({
    provider: 'github',
    fullName: 'acme/galewshot',
    host: 'github.example.test',
    readCommit: async (sha: string) =>
      host.commits.has(sha) ? { sha, message: 'release', committedAt: null } : null,
    tagCommit: async ({ name, sha }: { name: string; sha: string }) => {
      const held = host.tags.get(name);
      if (held === undefined) {
        host.tags.set(name, sha);
        return { kind: 'created', name, sha };
      }
      return { kind: held === sha ? 'present' : 'conflict', name, sha: held };
    },
  }),
}));

let projectId: string;
let ownerId: string;
let token: string;
const fx = releaseWorld(() => ({ projectId, ownerId }));

beforeEach(async () => {
  await truncateAll();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  token = await userToken(ownerId);
  const bindingId = await fx.declareProduction({}, 'none');
  await declareProductionDocument({ projectId, ownerId, bindingId, probes: 'none' });
  host.tags.clear();
  host.commits = new Set([SHIPPED, OTHER]);
});

/** 0.16.1 as Forge recorded it: cut, finished at SHIPPED and shipped, its tag never put (no host then). */
async function release0161(shipped = true): Promise<string> {
  const metadata = {
    source: 'release-batch',
    issueIds: [],
    ...(shipped ? { finish: { state: 'finished', commit: SHIPPED } } : {}),
    tagOwed: { name: 'v0.16.1', commit: SHIPPED, from: 'finish', at: '2026-12-30T10:00:00Z' },
    tag: {
      state: 'untagged',
      name: 'v0.16.1',
      commit: SHIPPED,
      created: false,
      on: null,
      code: 'RELEASE_TAG_NO_SOURCE_HOST',
      reason: 'the project has no source host binding',
      at: '2026-12-30T10:00:01Z',
    },
  };
  const [run] = await rows<{ id: string }>(sql`
    INSERT INTO pipeline_runs (project_id, kind, status, release_version, release_released_at, metadata)
    VALUES (${projectId}, 'system', ${shipped ? 'completed' : 'running'}, '0.16.1',
            ${shipped ? new Date('2026-12-30T10:05:00Z').toISOString() : null},
            ${JSON.stringify(metadata)}::jsonb)
    RETURNING id`);
  if (!run) throw new Error('no release run planted');
  return run.id;
}

const tag = (body: Record<string, unknown>) =>
  api(token, 'POST', `/api/projects/${projectId}/release-tags`, body);
const codes = (body: unknown) =>
  ((body as { error?: { refusals?: { code: string }[] } }).error?.refusals ?? []).map(
    (r) => r.code,
  );
const tagOf = async (runId: string) =>
  (
    await rows<{ tag: Record<string, unknown> }>(
      sql`SELECT metadata -> 'tag' AS tag FROM pipeline_runs WHERE id = ${runId}`,
    )
  )[0]?.tag;
const releaseTag = async () => {
  const read = await api(token, 'GET', `/api/projects/${projectId}/releases/0.16.1`);
  expect(read.status, JSON.stringify(read.body)).toBe(200);
  return (read.body as { release: { tag: Record<string, unknown> | null } }).release.tag;
};

describe('a release Forge recorded shipped gets its missing tag once the host is bound (REQ-169)', () => {
  it('BC-1, BC-4: galewshot 0.16.1 is tagged at its recorded commit, recorded who and when, and its page shows the tag', async () => {
    const runId = await release0161();
    const res = await tag({ version: '0.16.1', commit: SHIPPED });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ name: 'v0.16.1', commit: SHIPPED, state: 'created', runId });
    expect(host.tags.get('v0.16.1')).toBe(SHIPPED);
    const kept = await tagOf(runId);
    expect(kept).toMatchObject({ state: 'tagged', commit: SHIPPED, created: true });
    expect(kept?.backfill).toMatchObject({ by: { id: ownerId } });
    expect(await releaseTag()).toMatchObject({
      state: 'tagged',
      name: 'v0.16.1',
      backfill: { by: { id: ownerId } },
    });
  });

  it('BC-2: a release Forge did not record shipped is refused by name, and nothing is tagged or written', async () => {
    const runId = await release0161(false);
    const res = await tag({ version: '0.16.1', commit: SHIPPED });
    expect(codes(res.body)).toEqual(['RELEASE_TAG_NOT_SHIPPED']);
    expect(host.tags.size).toBe(0);
    expect(await tagOf(runId)).toMatchObject({ state: 'untagged' });
  });

  it('BC-2: a shipped commit the repository does not hold is refused by name, and nothing is tagged or written', async () => {
    const runId = await release0161();
    host.commits.delete(SHIPPED);
    const res = await tag({ version: '0.16.1', commit: SHIPPED });
    expect(codes(res.body)).toEqual(['RELEASE_TAG_COMMIT_UNKNOWN']);
    expect(host.tags.size).toBe(0);
    expect(await tagOf(runId)).toMatchObject({ state: 'untagged' });
  });

  it('a commit other than the recorded one is refused, naming the recorded commit', async () => {
    await release0161();
    const res = await tag({ version: '0.16.1', commit: MISSING });
    expect(codes(res.body)).toEqual(['RELEASE_TAG_COMMIT_NOT_RECORDED']);
    expect(JSON.stringify(res.body)).toContain(SHIPPED);
    expect(host.tags.size).toBe(0);
  });

  it('BC-3: a tag already at another commit is refused by name and moves nothing', async () => {
    const runId = await release0161();
    host.tags.set('v0.16.1', OTHER);
    const res = await tag({ version: '0.16.1', commit: SHIPPED });
    expect(res.status).toBe(409);
    expect(codes(res.body)).toEqual(['RELEASE_TAG_CONFLICT']);
    expect(host.tags.get('v0.16.1')).toBe(OTHER);
    expect(await tagOf(runId)).toMatchObject({ state: 'untagged' });
  });

  it('BC-3: a tag already at the same commit answers already tagged and writes nothing', async () => {
    const runId = await release0161();
    host.tags.set('v0.16.1', SHIPPED);
    const res = await tag({ version: '0.16.1', commit: SHIPPED });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body).toMatchObject({ state: 'present', backfill: null });
    expect(await tagOf(runId)).toMatchObject({ state: 'untagged' });
  });

  it('a version no release of the project wears is still refused as not deployed outside Forge', async () => {
    const res = await tag({ version: '0.17.0', commit: SHIPPED });
    expect(codes(res.body)).toEqual(['RELEASE_TAG_NOT_DEPLOYED_OUTSIDE']);
    expect(host.tags.size).toBe(0);
    const [n] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM pipeline_runs WHERE project_id = ${projectId} AND release_version IS NOT NULL`,
    );
    expect(n?.n).toBe(0);
  });
});
