/**
 * @direct-test-of packages/core/src/issues/merge-marker.ts
 * @direct-test-of packages/core/src/issues/ops-delivery.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { userToken } from '../helpers/api.js';
import {
  closeWorld,
  ok,
  type Reply,
  requester,
  startQueue,
  testEnv,
} from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  classAsCodeProperty,
  createTestDevice,
  createTestProject,
  createTestUser,
  rows,
} from '../helpers/factories.js';
import { seedProjectDocument } from '../helpers/release-world.js';

const DELIVERY = 'Silo bucket `flexcore-media` and its key, handed over as flexcore variables';
const NOTES = JSON.stringify({
  section: 'Added',
  title: 'A Silo bucket and key for flexcore',
  userFacing: 'Flexcore can store its media in Silo.',
});

let projectId = '';
let ownerId = '';
let call: (who: string, method: string, path: string, body?: unknown) => Promise<Reply>;

beforeAll(async () => {
  testEnv();
  const { app } = await import('../../src/index.js');
  await startQueue();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  const master = (await createTestUser({ kind: 'agent' })).id;
  await addProjectMember(projectId, master, 'member');
  const { mintPat } = await import('../../src/credentials/pat.js');
  const deviceId = await createTestDevice(master);
  const box = await mintPat({
    permissions: ['*'],
    userId: master,
    name: 'silo-master',
    deviceId,
    projectIds: [projectId],
  });
  call = requester(app, { box: box.plaintext, owner: await userToken(ownerId) });
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

let seq = 500;
async function opsIssue(status = 'in_progress'): Promise<string> {
  const id = randomUUID();
  seq += 1;
  await rows(sql`
    INSERT INTO issues (id, project_id, iss_seq, title, status, created_by_id, release_notes)
    VALUES (${id}, ${projectId}, ${seq}, 'silo bucket for flexcore', ${status}, ${ownerId}, ${NOTES}::jsonb)`);
  await rows(sql`
    INSERT INTO issue_criteria (issue_id, n, statement, position)
    VALUES (${id}, 1, 'flexcore holds the bucket key as variables', 0)`);
  await classAsCodeProperty(projectId, ownerId, id);
  return id;
}

const refusalOf = (r: Reply) => {
  const e = (r.json as { error?: { code?: string; message?: string; refusals?: unknown[] } }).error;
  const first = (e?.refusals as Array<{ code: string; detail: string }> | undefined)?.[0];
  return { code: first?.code ?? e?.code ?? '', detail: first?.detail ?? e?.message ?? '' };
};

const move = (id: string, toStatus: string) =>
  call('box', 'POST', `/api/issues/${id}/transition`, { toStatus });

describe('ISS-2281 a project with no repository records an ops delivery and closes it (FB-1598)', () => {
  it('takes the mark naming the delivery, then awaiting_release and closed', async () => {
    const id = await opsIssue();
    ok(await call('box', 'POST', `/api/issues/${id}/merge`, { landing: DELIVERY }));
    ok(
      await call('box', 'PATCH', `/api/issues/${id}`, {
        sessionContext: {
          lease: { holder: 'silo-master', renewedAt: new Date().toISOString(), minutes: 60 },
        },
      }),
    );
    ok(await move(id, 'awaiting_release'));
    ok(await move(id, 'closed'));
    const [row] = await rows<{ status: string; merged_landing: string | null }>(
      sql`SELECT status, merged_landing FROM issues WHERE id = ${id}`,
    );
    expect(row).toEqual({ status: 'closed', merged_landing: DELIVERY });
  });

  it('takes a note as the delivery', async () => {
    const id = await opsIssue();
    ok(await call('box', 'POST', `/api/issues/${id}/merge`, { note: DELIVERY }));
  });

  it('refuses a mark naming no delivery, or a commit, naming the mark that works', async () => {
    const id = await opsIssue();
    for (const body of [{}, { commit: 'ab12'.repeat(10), note: DELIVERY }]) {
      const refused = refusalOf(await call('box', 'POST', `/api/issues/${id}/merge`, body));
      expect(refused.code).toBe('PROJECT_DOCUMENT_NOT_FOUND');
      expect(refused.detail).toContain(`POST /api/issues/${id}/merge`);
      expect(refused.detail).toContain('`landing`');
      expect(refused.detail).toContain('PUT /api/projects/');
    }
    const [row] = await rows<{ merged_at: unknown }>(
      sql`SELECT merged_at FROM issues WHERE id = ${id}`,
    );
    expect(row?.merged_at).toBeNull();
  });

  it('a close straight from in_progress names the mark and the two moves', async () => {
    const id = await opsIssue();
    ok(
      await call('box', 'PATCH', `/api/issues/${id}`, {
        sessionContext: {
          lease: { holder: 'silo-master', renewedAt: new Date().toISOString(), minutes: 60 },
        },
      }),
    );
    const refused = refusalOf(await move(id, 'closed'));
    expect(refused.code).toBe('DESIGN_NOT_DELIVERED');
    expect(refused.detail).toContain('/merge');
    expect(refused.detail).toContain('`awaiting_release`');
    expect(refused.detail).toContain('`landing`');
  });

  it('a document declaring the source alone is refused, naming the mark that needs none', async () => {
    const r = await call('owner', 'PUT', `/api/projects/${projectId}/config`, {
      baseRevision: null,
      document: { source: { type: 'none' } },
    });
    expect(r.status).toBe(422);
    const all = JSON.stringify(r.json);
    expect(all).toContain('/merge');
    expect(all).toContain('records a delivery with no document');
  });

  it('takes an issue still at open from the delivery mark to closed with no claim (Silo ISS-1)', async () => {
    const id = await opsIssue('open');
    ok(await call('box', 'POST', `/api/issues/${id}/merge`, { landing: DELIVERY }));
    ok(await move(id, 'awaiting_release'));
    ok(await move(id, 'closed'));
    const [row] = await rows<{ status: string }>(sql`SELECT status FROM issues WHERE id = ${id}`);
    expect(row?.status).toBe('closed');
  });

  it('every refusal from open names the move that works from open', async () => {
    const id = await opsIssue('open');
    ok(await call('box', 'POST', `/api/issues/${id}/merge`, { note: DELIVERY }));
    for (const [to, code] of [
      ['closed', 'DESIGN_NOT_DELIVERED'],
      ['in_progress', 'NO_HOLDER'],
    ] as const) {
      const refused = refusalOf(await move(id, to));
      expect(refused.code).toBe(code);
      expect(refused.detail).toContain('from `open` to `awaiting_release`');
      expect(refused.detail).toContain('no claim is needed');
    }
  });

  it('asks an open issue for its mark, and leaves one a run holds to that run', async () => {
    const id = await opsIssue('open');
    expect(refusalOf(await move(id, 'awaiting_release')).code).toBe('MERGE_NOT_RECORDED');
    ok(await call('box', 'POST', `/api/issues/${id}/merge`, { landing: DELIVERY }));
    ok(
      await call('owner', 'PATCH', `/api/issues/${id}`, {
        sessionContext: {
          lease: { holder: 'another-run', renewedAt: new Date().toISOString(), minutes: 60 },
        },
      }),
    );
    expect(refusalOf(await move(id, 'awaiting_release')).code).toBe('NOT_THE_HOLDER');
  });

  it('a project that lands in a repository is refused open to awaiting_release, naming the claim', async () => {
    const id = await opsIssue('open');
    ok(await call('box', 'POST', `/api/issues/${id}/merge`, { landing: DELIVERY }));
    await seedProjectDocument(projectId, ownerId, { environments: {} });
    try {
      const refused = refusalOf(await move(id, 'awaiting_release'));
      expect(refused.code).toBe('ILLEGAL_TRANSITION');
      expect(refused.detail).toContain('claim it first');
      expect(refused.detail).toContain('`in_progress`');
    } finally {
      await rows(sql`DELETE FROM project_config_documents WHERE project_id = ${projectId}`);
    }
  });
});
