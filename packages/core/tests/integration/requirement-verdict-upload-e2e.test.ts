/**
 * ISS-2396 c7 (FB-1711): a judge recording a verdict at a requirement, with no issue behind it, keeps
 * its screenshots and clips in Forge. The file goes on a comment of the requirement through the
 * comment attachment door; the verdict cites it by its id, its name or its download address; the
 * verdict list and the requirement's coverage answer the file so a reader opens it. A citation naming
 * a file the requirement does not hold, or a path on the machine that took it, is refused by name.
 * Through the app's own routes, against real Postgres.
 *
 * @direct-test-of packages/core/src/comments/attachment-routes.ts
 * @direct-test-of packages/core/src/comments/read.ts
 * @direct-test-of packages/core/src/requirements/verdict-files.ts
 * @direct-test-of packages/core/src/requirements/verdicts.ts
 * @direct-test-of packages/core/src/requirements/verdicts-read.ts
 * @direct-test-of packages/core/src/uploads/attachment-lookup.ts
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, type Doc, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  createTestProject,
  createTestUser,
  makeAgreeReady,
} from '../helpers/factories.js';
import { plantLiveBuild } from '../helpers/live-build.js';

const LIVE = '9999999999999999999999999999999999999999';
const SHIPPED = '1111111111111111111111111111111111111111';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

let projectId = '';
let person = '';
let reader = '';
let req = '';

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
  plantLiveBuild(LIVE, { [SHIPPED]: true });
  const owner = await createTestUser({ verified: true });
  projectId = (await createTestProject(owner.id)).id;
  await addProjectMember(projectId, owner.id, 'admin');
  person = await userToken(owner.id);
  const viewer = await createTestUser({ verified: true });
  await addProjectMember(projectId, viewer.id, 'viewer');
  reader = await userToken(viewer.id);
  req = await agreedRequirement(owner.id);
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

async function ok(r: Promise<{ status: number; body: unknown }>): Promise<Doc> {
  const res = await r;
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return res.body as Doc;
}

async function agreedRequirement(ownerId: string): Promise<string> {
  const on = (path: string, body: unknown) =>
    api(person, 'POST', `/api/projects/${projectId}${path}`, body);
  const created = await ok(
    on('/requirements', {
      title: 'Sign-up page',
      reason: 'planted',
      criteria: [{ body: 'A visitor signs up from the landing page' }],
    }),
  );
  const key = String(created.key);
  await makeAgreeReady(projectId, Number(key.slice(4)), ownerId);
  await ok(on(`/requirements/${key}/revisions/1/propose`, {}));
  await ok(on(`/requirements/${key}/revisions/1/accept`, { reason: 'Accepted for this test.' }));
  await ok(on(`/requirements/${key}/agree`, { revision: 1, reason: 'Agreed for this test.' }));
  return key;
}

async function upload(commentId: string, name: string) {
  const { app } = await import('../../src/index.js');
  const fd = new FormData();
  fd.append('file', new File([PNG], name, { type: 'image/png' }));
  const res = await app.fetch(
    new Request(`http://forge.test/api/comments/${commentId}/attachments`, {
      method: 'POST',
      headers: { authorization: `Bearer ${person}` },
      body: fd,
    }),
  );
  return { status: res.status, body: (await res.json()) as Doc };
}

const judge = (evidence: string[]) =>
  api(person, 'POST', `/api/projects/${projectId}/requirements/${req}/verdicts`, {
    criterion: 'BC-1',
    verdict: 'pass',
    reason: 'signed up on the running build',
    identity: { kind: 'commit', sha: SHIPPED },
    evidence,
  });

const refusalsOf = (res: { body: unknown }) =>
  ((res.body as Doc).error?.refusals ?? []) as Array<{
    code: string;
    path: string;
    detail: string;
  }>;

describe('a verdict at a requirement cites a file kept on the requirement (ISS-2396 c7)', () => {
  let file = { id: '', name: '', url: '' };

  it('takes a picture on a comment of the requirement and serves it to a reader', async () => {
    const note = await ok(
      api(person, 'POST', `/api/projects/${projectId}/requirements/${req}/comments`, {
        intent: 'note',
        body: 'Sign-up judged on the running build; screenshot attached.',
      }),
    );
    const commentId = String((note.comment as Doc | undefined)?.id ?? note.id);

    const res = await upload(commentId, 'signup-done.png');

    expect(res.status, JSON.stringify(res.body)).toBe(201);
    file = { id: String(res.body.id), name: String(res.body.name), url: String(res.body.url) };
    const served = await api(reader, 'GET', file.url);
    expect(served.status, JSON.stringify(served.body)).toBe(200);
  });

  it('records a verdict citing the file by name, id and download address, and answers the file', async () => {
    for (const cited of [file.name, file.id, file.url, `https://forge-dev.example${file.url}`]) {
      const res = await judge([cited]);
      expect(res.status, `${cited}: ${JSON.stringify(res.body)}`).toBe(201);
    }
    const listed = await ok(
      api(reader, 'GET', `/api/projects/${projectId}/requirements/${req}/verdicts`),
    );
    const rows = listed.verdicts as Doc[];
    for (const row of rows.slice(0, 4)) {
      expect(row.files).toEqual([
        { attachmentId: file.id, name: 'signup-done.png', mime: 'image/png', url: file.url },
      ]);
    }
    const page = await ok(api(reader, 'GET', `/api/projects/${projectId}/requirements/${req}`));
    const bc = ((page.standing as Doc).coverage as Doc[]).find((c) => c.code === 'BC-1') as Doc;
    const newest = (bc.verdicts as Doc[])[0] as Doc;
    expect(newest.files).toEqual([
      { attachmentId: file.id, name: 'signup-done.png', mime: 'image/png', url: file.url },
    ]);
  });

  it('refuses a citation naming a file the requirement does not hold, saying where to upload', async () => {
    const res = await judge(['signup-missing.png']);

    expect(res.status).toBe(422);
    const [refusal] = refusalsOf(res);
    expect([refusal?.code, refusal?.path]).toEqual([
      'REQUIREMENT_VERDICT_EVIDENCE_UNHELD',
      '/evidence/0',
    ]);
    expect(refusal?.detail).toContain('POST /api/comments/:commentId/attachments');
  });

  it('refuses a path on the machine that took it', async () => {
    const res = await judge(['/tmp/judge/signup.png']);

    expect(res.status).toBe(422);
    const [refusal] = refusalsOf(res);
    expect(refusal?.code).toBe('REQUIREMENT_VERDICT_EVIDENCE_UNHELD');
    expect(refusal?.detail).toContain('path on the machine');
  });

  it('keeps taking a web link, a repository path and a sentence, which name no file', async () => {
    const res = await judge([
      'https://forge-dev.example/clips/signup.webm',
      'packages/web/signup.tsx',
      './README.md',
      'GET /api/orders/1042/reorder answered 200 with the 3 in-stock lines',
    ]);

    expect(res.status, JSON.stringify(res.body)).toBe(201);
  });
});
