/**
 * A members PATCH never changes a member's permissions silently (ISS-1953): a `grants` list that
 * would drop a held grant is refused by name unless `replace: true`, an accepted change answers
 * what it added and removed, and `addGrants` / `removeGrants` change named grants without
 * restating the list.
 *
 * @direct-test-of packages/core/src/projects/members-routes.ts
 * @direct-test-of packages/core/src/projects/service.ts
 */

import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { api, userToken } from '../helpers/api.js';
import { addProjectMember, createTestProject, createTestUser } from '../helpers/factories.js';

let projectId: string;
let ownerToken: string;

beforeAll(async () => {
  const owner = await createTestUser({ verified: true });
  const project = await createTestProject(owner.id);
  await addProjectMember(project.id, owner.id, 'admin');
  projectId = project.id;
  ownerToken = await userToken(owner.id);
});

async function memberWith(grants: string[]) {
  const user = await createTestUser({ kind: 'agent' });
  await addProjectMember(projectId, user.id, 'member');
  await db.execute(
    sql`UPDATE project_members SET grants = ${sql.raw(`ARRAY[${grants.map((g) => `'${g}'`).join(',')}]::text[]`)}
        WHERE user_id = ${user.id} AND project_id = ${projectId}`,
  );
  return user.id;
}

async function heldGrants(userId: string): Promise<string[]> {
  const r = await db.execute(
    sql`SELECT grants FROM project_members WHERE user_id = ${userId} AND project_id = ${projectId}`,
  );
  return (
    ((r as unknown as { rows?: { grants: string[] }[] }).rows ?? (r as never))[0]?.grants ?? []
  );
}

const patch = (userId: string, body: unknown) =>
  api(ownerToken, 'PATCH', `/api/projects/${projectId}/members/${userId}`, body);

describe('a members PATCH and the grants a member holds', () => {
  it('refuses a grants list that would drop a held grant, naming it, and writes nothing', async () => {
    const id = await memberWith(['deploys.run', 'shares.public']);
    const res = await patch(id, { grants: ['members.admin'] });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe('PROJECT_MEMBER_GRANTS_WOULD_DROP');
    expect(JSON.stringify(res.body)).toContain('deploys.run, shares.public');
    expect(JSON.stringify(res.body)).toMatch(/addGrants/);
    expect(JSON.stringify(res.body)).toMatch(/replace: true/);
    expect(await heldGrants(id)).toEqual(['deploys.run', 'shares.public']);
  });

  it('takes the same list with replace: true and answers added and removed', async () => {
    const id = await memberWith(['deploys.run', 'shares.public']);
    const res = await patch(id, { grants: ['members.admin', 'shares.public'], replace: true });
    expect(res.status).toBe(200);
    expect(res.body.added).toEqual(['members.admin']);
    expect(res.body.removed).toEqual(['deploys.run']);
    expect((await heldGrants(id)).sort()).toEqual(['members.admin', 'shares.public']);
  });

  it('takes a list that keeps every held grant, with nothing removed', async () => {
    const id = await memberWith(['deploys.run']);
    const res = await patch(id, { grants: ['deploys.run', 'members.admin'] });
    expect(res.status).toBe(200);
    expect(res.body.added).toEqual(['members.admin']);
    expect(res.body.removed).toEqual([]);
  });

  it('adds and removes named grants without restating the list', async () => {
    const id = await memberWith(['deploys.run', 'shares.public']);
    const res = await patch(id, { addGrants: ['members.admin'], removeGrants: ['shares.public'] });
    expect(res.status).toBe(200);
    expect(res.body.added).toEqual(['members.admin']);
    expect(res.body.removed).toEqual(['shares.public']);
    expect((await heldGrants(id)).sort()).toEqual(['deploys.run', 'members.admin']);
  });

  it('refuses an unknown grant in addGrants or removeGrants by name, at its path', async () => {
    const id = await memberWith(['deploys.run']);
    for (const field of ['addGrants', 'removeGrants']) {
      const res = await patch(id, { [field]: ['no.such.grant'] });
      expect(res.status).toBe(422);
      expect(res.body.code).toBe('MEMBER_GRANT_UNKNOWN_PERMISSION');
      expect(JSON.stringify(res.body)).toContain(`/${field}/0`);
    }
    expect(await heldGrants(id)).toEqual(['deploys.run']);
  });

  it('refuses grants together with addGrants or removeGrants, and replace without grants', async () => {
    const id = await memberWith(['deploys.run']);
    const both = await patch(id, { grants: ['deploys.run'], addGrants: ['members.admin'] });
    expect(both.body.code).toBe('PROJECT_MEMBER_GRANTS_WITH_DELTA');
    const lone = await patch(id, { addGrants: ['members.admin'], replace: true });
    expect(lone.body.code).toBe('PROJECT_MEMBER_REPLACE_WITHOUT_GRANTS');
    expect(await heldGrants(id)).toEqual(['deploys.run']);
  });

  it('answers a role-only change with nothing added or removed', async () => {
    const id = await memberWith(['deploys.run']);
    const res = await patch(id, { role: 'viewer' });
    expect(res.status).toBe(200);
    expect(res.body.added).toEqual([]);
    expect(res.body.removed).toEqual([]);
    expect(await heldGrants(id)).toEqual(['deploys.run']);
  });

  // ISS-2289: `expiresAt` was dropped in silence, so a grant asked for a time was held for good
  it('refuses a grant asked for a time by name, and writes nothing', async () => {
    const id = await memberWith(['shares.public']);
    const res = await patch(id, { addGrants: ['deploys.run'], expiresAt: '2030-01-01T00:00:00Z' });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('expiresAt');
    expect(JSON.stringify(res.body)).toContain('A grant has no end here');
    expect(await heldGrants(id)).toEqual(['shares.public']);
  });
});
