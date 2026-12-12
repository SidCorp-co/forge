/**
 * ISS-1776: a master of a project seated on a cross-project case reads that case and its log through
 * its project-fenced credential; a project with no seat on it still reads it as absent.
 *
 * @direct-test-of packages/core/src/cases/access.ts
 * @direct-test-of packages/core/src/cases/service.ts
 */

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fencedSessionCredential } from '../../src/agent-sessions/index.js';
import { issueWorkspaceCredential } from '../../src/devices/workspace-credential.js';
import { api, userToken } from '../helpers/api.js';
import { closeWorld, type Doc, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  createTestDevice,
  createTestProject,
  createTestUser,
} from '../helpers/factories.js';

let home = '';
let seated = '';
let bystander = '';
let caseId = '';
const fenced = {} as Record<'seated' | 'bystander' | 'checkout', string>;

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
  const owner = await createTestUser({ verified: true });
  const seatedOwner = await createTestUser({ verified: true });
  const otherOwner = await createTestUser({ verified: true });
  home = (await createTestProject(owner.id)).id;
  seated = (await createTestProject(seatedOwner.id)).id;
  bystander = (await createTestProject(otherOwner.id)).id;
  const deviceId = await createTestDevice(owner.id);
  const seatedMaster = await createTestUser({ kind: 'agent' });
  const bystanderMaster = await createTestUser({ kind: 'agent' });
  await addProjectMember(seated, seatedMaster.id, 'member');
  await addProjectMember(bystander, bystanderMaster.id, 'member');
  fenced.seated = await fencedSessionCredential({
    sessionId: randomUUID(),
    deviceId,
    userId: seatedMaster.id,
    projectId: seated,
    permissions: ['projects:read'],
  });
  fenced.bystander = await fencedSessionCredential({
    sessionId: randomUUID(),
    deviceId,
    userId: bystanderMaster.id,
    projectId: bystander,
    permissions: ['projects:read'],
  });
  fenced.checkout = await issueWorkspaceCredential({
    deviceId,
    projectId: seated,
    holderUserId: seatedMaster.id,
  });
  const ownerToken = await userToken(owner.id);
  const opened = await api(ownerToken, 'POST', `/api/projects/${home}/cases`, {
    title: 'a cross-project need',
    as: 'master',
    message: 'first',
    seats: [{ role: 'peer_master', projectId: seated }],
  });
  expect(opened.status).toBe(201);
  caseId = (opened.body as Doc).id as string;
}, 120_000);

afterAll(closeWorld);

describe('a case read on a project-fenced credential', () => {
  it('a project seated on the case reads it and its log', async () => {
    const r = await api(fenced.seated, 'GET', `/api/cases/${caseId}`);
    expect(r.status).toBe(200);
    expect((r.body as Doc).log).toHaveLength(1);
  });

  it("a seated project's checkout credential reads it", async () => {
    const r = await api(fenced.checkout, 'GET', `/api/cases/${caseId}`);
    expect(r.status).toBe(200);
  });

  it("a seated project finds the case in its own project's list, a bystander does not", async () => {
    const mine = await api(fenced.seated, 'GET', `/api/projects/${seated}/cases`);
    expect(mine.status).toBe(200);
    expect(((mine.body as Doc).cases as Doc[]).map((c) => c.id)).toContain(caseId);
    const theirs = await api(fenced.bystander, 'GET', `/api/projects/${bystander}/cases`);
    expect(((theirs.body as Doc).cases as Doc[]).map((c) => c.id)).not.toContain(caseId);
  });

  it('a project with no seat on the case reads it as absent', async () => {
    const r = await api(fenced.bystander, 'GET', `/api/cases/${caseId}`);
    expect([r.status, (r.body as Doc).code]).toEqual([404, 'CASE_NOT_FOUND']);
  });
});
