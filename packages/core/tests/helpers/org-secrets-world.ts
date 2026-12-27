// An org with two projects that may declare its shared secrets, one that does not, and another org's
// project (REQ-155), for `integration/org-secrets*-e2e.test.ts`.

import { sql } from 'drizzle-orm';
import { expect } from 'vitest';
import { mintPat } from '../../src/credentials/pat.js';
import { deviceTokenNameFor, workspaceTokenNameFor } from '../../src/credentials/pat-format.js';
import { db } from '../../src/db/client.js';
import { api, userToken } from './api.js';
import {
  addProjectMember,
  bindTestRunner,
  createTestDevice,
  createTestProject,
  createTestUser,
  rows,
  seedOrg,
  truncateAll,
} from './factories.js';
import { type LogLines, recordLogLines } from './log-lines.js';
import { seedProjectDocument } from './release-world.js';

export const SCOPE = 'shared';
export const NAME = 'stripe-key';
export const REF = `secret://${SCOPE}/${NAME}`;
export const FIRST = 'org-shared-value-Qm4tZ8vK2nP6rW9x';
export const SECOND = 'org-rotated-value-Lh7cB3yD5gJ1sF0a';

export const world = {
  ownerId: '',
  orgId: '',
  orgAdmin: '',
  orgAdminId: '',
  /** Admin of every project here, a plain member of the org. */
  projectAdmin: '',
  projectAdminId: '',
  member: '',
  a: '',
  b: '',
  undeclared: '',
  foreign: '',
  box: '',
  boxToken: '',
  agent: '',
};

export const codeOf = (body: unknown): string | undefined => {
  const b = body as { code?: string; error?: { code?: string } };
  return b.error?.code ?? b.code;
};

export async function ok<T = Record<string, unknown>>(
  r: Promise<{ status: number; body: unknown }>,
) {
  const res = await r;
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return res.body as T;
}

export async function refusedAs(
  r: Promise<{ status: number; body: unknown }>,
  status: number,
  code: string,
): Promise<string> {
  const res = await r;
  const said = JSON.stringify(res.body);
  expect([res.status, codeOf(res.body)], said).toEqual([status, code]);
  expect(said).not.toContain(FIRST);
  expect(said).not.toContain(SECOND);
  return said;
}

export const orgDoor = (scope = SCOPE, name = NAME) =>
  `/api/orgs/${world.orgId}/secrets/${scope}/${name}`;
export const declarationDoor = (projectId: string) =>
  `/api/projects/${projectId}/org-secrets/${SCOPE}/${NAME}`;
export const variables = (projectId: string) => `/api/projects/${projectId}/variables`;

export const store = (value: string, token = world.orgAdmin) =>
  api(token, 'PUT', orgDoor(), { value });
export const declare = (projectId: string, token = world.projectAdmin) =>
  api(token, 'PUT', declarationDoor(projectId));

export interface Row {
  id: string;
  key: string;
  ref: string | null;
  sensitive: boolean;
  shared?: true;
  value: string | null;
}

export const listed = async (projectId: string, token = world.projectAdmin) =>
  (await ok<{ variables: Row[] }>(api(token, 'GET', variables(projectId)))).variables;

export async function sharedRow(projectId: string): Promise<Row> {
  const row = (await listed(projectId)).find((v) => v.ref === `${SCOPE}/${NAME}`);
  if (!row) throw new Error(`project ${projectId} lists no ${REF}`);
  return row;
}

export const reveal = (projectId: string, variable: string, token = world.projectAdmin) =>
  api(token, 'POST', `${variables(projectId)}/${variable}/reveal`);

export const readValue = async (projectId: string) =>
  (await ok<{ value: string }>(reveal(projectId, (await sharedRow(projectId)).id))).value;

export const acting = (projectId: string, run?: string, token = world.boxToken) =>
  api(
    token,
    'GET',
    `/api/projects/${projectId}/acting-secrets/${SCOPE}/${NAME}${run ? `?run=${run}` : ''}`,
  );

export async function declareActing(projectId: string, readers: string[]): Promise<void> {
  const owner = await userToken(world.ownerId);
  const held = await ok<{ revision: number; document: Record<string, unknown> }>(
    api(owner, 'GET', `/api/projects/${projectId}/config`),
  );
  await ok(
    api(owner, 'PUT', `/api/projects/${projectId}/config`, {
      baseRevision: held.revision,
      document: { ...held.document, actingSecrets: [{ secret: REF, readers }] },
    }),
  );
}

export interface Event {
  act: string;
  key: string;
  actor: string | null;
  agency: string | null;
  detail: Record<string, unknown>;
  at: string;
}

export const events = async (projectId: string) =>
  (await ok<{ events: Event[] }>(api(world.projectAdmin, 'GET', `${variables(projectId)}/events`)))
    .events;

export const reveals = async (projectId: string) =>
  (await events(projectId)).filter((e) => e.act === 'revealed' && e.key === REF);

/** Every row core keeps of a shared secret, as text, for a value that must be nowhere in it. */
export const everythingKept = async () =>
  JSON.stringify([
    await rows(sql`SELECT * FROM project_variable_events`),
    await rows(sql`SELECT * FROM org_secret_events`),
    await rows(sql`SELECT encode(value_enc, 'escape') AS enc, * FROM org_secrets`),
    await rows(sql`SELECT * FROM org_secret_declarations`),
    await rows(sql`SELECT * FROM project_secrets`),
  ]);

export async function joinOrg(
  userId: string,
  orgId: string,
  role: 'admin' | 'member',
): Promise<void> {
  await db.execute(
    sql`INSERT INTO organization_members (org_id, user_id, role) VALUES (${orgId}, ${userId}, ${role})`,
  );
}

export let log: LogLines;

export async function seedOrgSecretWorld(): Promise<void> {
  await truncateAll();
  const person = async () => (await createTestUser({ verified: true })).id;
  world.ownerId = await person();
  world.orgAdminId = await person();
  world.projectAdminId = await person();
  const memberId = await person();
  world.orgId = await seedOrg(world.ownerId);
  await joinOrg(world.orgAdminId, world.orgId, 'admin');
  await joinOrg(world.projectAdminId, world.orgId, 'member');
  const project = async (orgId?: string) =>
    (await createTestProject(world.ownerId, orgId ? { orgId } : {})).id;
  world.a = await project(world.orgId);
  world.b = await project(world.orgId);
  world.undeclared = await project(world.orgId);
  world.foreign = await project();
  world.box = await createTestDevice(world.ownerId);
  for (const id of [world.a, world.b, world.undeclared, world.foreign]) {
    await addProjectMember(id, world.projectAdminId, 'admin');
    await addProjectMember(id, memberId, 'member');
    await bindTestRunner(id, world.box);
    await seedProjectDocument(id, world.ownerId, {
      defaultBranch: 'main',
      environments: {
        production: { tier: 'production', deploysFrom: 'main', deployment: { mode: 'external' } },
      },
    });
  }
  world.orgAdmin = await userToken(world.orgAdminId);
  world.projectAdmin = await userToken(world.projectAdminId);
  world.member = await userToken(memberId);
  world.boxToken = (
    await mintPat({
      userId: world.ownerId,
      name: deviceTokenNameFor(world.box),
      scopes: ['read', 'write'],
      permissions: ['*'],
      projectIds: [],
      onBehalfOf: world.ownerId,
      deviceId: world.box,
    })
  ).plaintext;
  world.agent = (
    await mintPat({
      userId: world.ownerId,
      name: workspaceTokenNameFor(world.box, world.a),
      scopes: ['read', 'write'],
      permissions: ['*'],
      projectIds: [world.a],
      deviceId: world.box,
    })
  ).plaintext;
  log = recordLogLines();
}

export async function shared(): Promise<void> {
  await ok(store(FIRST));
  await ok(declare(world.a));
  await ok(declare(world.b));
}
