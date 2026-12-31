// FB-1537: the version door took an approver to the ask door, and no read named the pending request.
// @direct-test-of packages/core/src/release-batch/pending-approval.ts
// @direct-test-of packages/core/src/release-batch/approvals.ts
// @direct-test-of packages/core/src/release-batch/draft-approval.ts
// @direct-test-of packages/core/src/release-batch/version-routes.ts
// @direct-test-of packages/core/src/release-batch/queries.ts
// @direct-test-of packages/core/src/release-batch/release-read-views.ts
// @direct-test-of packages/core/src/release-batch/tool-view.ts
// @direct-test-of packages/core/src/release-page/sections.ts
// @direct-test-of packages/core/src/release-page/share-source.ts

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  createTestProject,
  createTestUser,
  rows,
  truncateAll,
} from '../helpers/factories.js';
import { registerAllIntegrations, releaseWorld } from '../helpers/release-world.js';

const COMMIT = 'a1b2c3d4'.padEnd(40, '0');
const APP = { id: 't-app', label: 'App', resourceUuid: 'app-uuid' };
type Pending = { pendingApproval: unknown };
const ASK_DOOR = /release-batches\/[^/\s`]+\/approvals(?!\/)/;

let projectId = '';
let ownerId = '';
let token = '';
const fx = releaseWorld(() => ({ projectId, ownerId }));

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  registerAllIntegrations();
  await startQueue();
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

beforeEach(async () => {
  await truncateAll();
  ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  await addProjectMember(projectId, ownerId, 'admin');
  token = await userToken(ownerId);
  await fx.declareProduction({ baseUrl: 'http://coolify.invalid', targets: [APP] }, 'none');
  await db.execute(sql`
    UPDATE project_config_documents
       SET document = jsonb_set(document, '{release,approval,required}', 'true'::jsonb)
     WHERE project_id = ${projectId}`);
  await fx.seedReleaseRunner();
});

async function cutRelease(asked: boolean) {
  const cut = await fx.claim([await fx.insertIssue()]);
  let approvalId: string | null = null;
  if (asked) {
    const [row] = await rows<{ id: string }>(sql`
      INSERT INTO release_approvals (project_id, run_id, requested_by_user, evidence_commit, evidence_reading)
      VALUES (${projectId}, ${cut.runId}, ${ownerId}, ${COMMIT}, 'GET /api/health 200 on staging')
      RETURNING id`);
    approvalId = String(row?.id);
  }
  return { runId: cut.runId, version: String(cut.version), approvalId };
}

const decideByVersion = (version: string, body: Record<string, unknown>) =>
  api(token, 'POST', `/api/projects/${projectId}/releases/${version}/approval`, body);

function follow(decide: string, body: Record<string, unknown>) {
  const [method, path] = decide.split(' ');
  expect(method).toBe('POST');
  return api(token, 'POST', String(path), body);
}

const approvalRow = async (id: string) =>
  (
    await rows<{ decision: string | null; decided_by_user: string | null; reason: string | null }>(
      sql`SELECT decision, decided_by_user, reason FROM release_approvals WHERE id = ${id}`,
    )
  )[0];

describe('FB-1537: the release approval door takes an approver to the decision, never the ask', () => {
  it('decides the one pending request of a cut release by its version, recorded on that request', async () => {
    const { version, approvalId } = await cutRelease(true);
    const res = await decideByVersion(version, { decision: 'approve', reason: 'staging read' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ id: approvalId, decision: 'approved' });
    expect(await approvalRow(String(approvalId))).toEqual({
      decision: 'approved',
      decided_by_user: ownerId,
      reason: 'staging read',
    });
  });

  it('carries the pending request and its decision path on every release read, and following it decides', async () => {
    const { runId, version, approvalId } = await cutRelease(true);
    const decide = `POST /api/projects/${projectId}/release-batches/${runId}/approvals/${approvalId}/decision`;
    const expected = { approvalId, decide };

    const release = await api(token, 'GET', `/api/projects/${projectId}/releases/${version}`);
    expect(release.status, JSON.stringify(release.body)).toBe(200);
    expect((release.body.release as Pending).pendingApproval).toEqual(expected);

    const batch = await api(token, 'GET', `/api/projects/${projectId}/release-batches/${runId}`);
    expect(batch.status, JSON.stringify(batch.body)).toBe(200);
    expect(batch.body.pendingApproval).toEqual(expected);

    const page = await api(
      token,
      'GET',
      `/api/projects/${projectId}/releases/${version}/page?view=user`,
    );
    expect(page.status, JSON.stringify(page.body)).toBe(200);
    expect((page.body.header as Pending).pendingApproval).toEqual(expected);

    const returned = await follow(decide, { decision: 'return', reason: 'old header on staging' });
    expect(returned.status, JSON.stringify(returned.body)).toBe(200);
    expect((await approvalRow(String(approvalId)))?.decision).toBe('returned');
    const after = await api(token, 'GET', `/api/projects/${projectId}/releases/${version}`);
    expect((after.body.release as Pending).pendingApproval).toBeNull();
  });

  it('refuses a cut release with no request asked by name, never naming the ask door, and takes the decision once asked', async () => {
    const { runId, version } = await cutRelease(false);
    const refused = await decideByVersion(version, { decision: 'approve', reason: 'ok' });
    expect(refused.status, JSON.stringify(refused.body)).toBe(422);
    expect(refused.body.code).toBe('RELEASE_APPROVAL_NOT_PENDING');
    expect(JSON.stringify(refused.body)).not.toMatch(ASK_DOOR);

    const [row] = await rows<{ id: string }>(sql`
      INSERT INTO release_approvals (project_id, run_id, requested_by_user, evidence_commit, evidence_reading)
      VALUES (${projectId}, ${runId}, ${ownerId}, ${COMMIT}, 'GET /api/health 200 on staging')
      RETURNING id`);
    const taken = await decideByVersion(version, { decision: 'approve', reason: 'ok' });
    expect(taken.status, JSON.stringify(taken.body)).toBe(200);
    expect((await approvalRow(String(row?.id)))?.decision).toBe('approved');
  });

  it('names the pending request and its decision path where a cut release is read as a draft, and that path decides', async () => {
    const { version, approvalId } = await cutRelease(true);
    const { draftDecisionRefusal } = await import('../../src/release-batch/draft-approval.js');
    const refusal = await draftDecisionRefusal(projectId, version);
    expect(refusal?.code).toBe('RELEASE_DRAFT_NOT_APPROVABLE');
    expect(refusal?.why).not.toMatch(ASK_DOOR);
    const decide = refusal?.why.match(/POST \S+\/decision/)?.[0];
    expect(decide, refusal?.why).toContain(String(approvalId));
    const res = await follow(String(decide), { decision: 'approve', reason: 'ok' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect((await approvalRow(String(approvalId)))?.decision).toBe('approved');
  });
});

describe('ISS-2402 c9: a release cut while an earlier one still runs waits on its approver too', () => {
  it('lists both pending approvals in needs-you decisions', async () => {
    const first = await cutRelease(true);
    await db.execute(sql`DELETE FROM jobs WHERE type = 'release_batch'`);
    const hotfix = await fx.insertIssue();
    await db.execute(sql`UPDATE issues SET priority = 'critical' WHERE id = ${hotfix}`);
    const cut = await fx.claim([hotfix]);
    await db.execute(sql`
      INSERT INTO release_approvals (project_id, run_id, requested_by_user, evidence_commit, evidence_reading)
      VALUES (${projectId}, ${cut.runId}, ${ownerId}, ${COMMIT}, 'GET /api/health 200 on staging')`);
    const read = await api(token, 'GET', `/api/projects/${projectId}/needs-you/decisions`);
    expect(read.status, JSON.stringify(read.body)).toBe(200);
    const keys = (read.body.decisions as { key: string }[]).map((d) => d.key);
    expect(keys).toEqual(expect.arrayContaining([first.version, String(cut.version)]));
  });
});
