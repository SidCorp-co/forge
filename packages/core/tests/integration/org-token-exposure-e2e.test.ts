// REQ-131, ISS-2095 c11: find and revoke by prefix, own organisation only, recorded, never shown.
// @direct-test-of packages/core/src/orgs/token-exposure.ts
// @direct-test-of packages/core/src/orgs/token-exposure-routes.ts

import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { api, patToken, userToken } from '../helpers/api.js';
import { createTestProject, createTestUser, rows } from '../helpers/factories.js';

let admin = '';
let holderSession = '';
let otherAdmin = '';
let orgId = '';
let otherOrgId = '';
let projectId = '';
let holderId = '';
let exposed = '';
let sibling = '';
let foreign = '';

const prefixOf = (token: string) => token.slice(0, 18);
const act = (who: string, org: string, what: string, prefix: string) =>
  api(who, 'POST', `/api/orgs/${org}/token-exposure/${what}`, { prefix });
const alive = async (token: string) =>
  (await api(token, 'GET', `/api/projects/${projectId}`)).status !== 401;
const orgOf = async (project: string) =>
  (await rows<{ org: string }>(sql`SELECT org_id AS org FROM projects WHERE id = ${project}`))[0]
    ?.org ?? '';

beforeAll(async () => {
  const owner = (await createTestUser({ verified: true })).id;
  const outsider = (await createTestUser({ verified: true })).id;
  holderId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(owner)).id;
  const otherProject = (await createTestProject(outsider)).id;
  orgId = await orgOf(projectId);
  otherOrgId = await orgOf(otherProject);
  await rows(sql`INSERT INTO project_members (user_id, project_id, role)
    VALUES (${holderId}, ${projectId}, 'member')`);
  admin = await userToken(owner);
  otherAdmin = await userToken(outsider);
  holderSession = await userToken(holderId);
  exposed = await patToken(holderId, [projectId]);
  sibling = await patToken(holderId, [projectId], 'sibling');
  foreign = await patToken(outsider, [otherProject]);
}, 120_000);

describe('an exposed token is found and revoked by its prefix (ISS-2095 c11)', () => {
  it('names the holding account, revokes that token alone and records both, never the token', async () => {
    const found = await act(admin, orgId, 'lookup', prefixOf(exposed));
    expect(found.status, JSON.stringify(found.body)).toBe(200);
    expect(found.body).toMatchObject({ result: 'found', token: { account: { id: holderId } } });
    expect(await alive(exposed)).toBe(true);

    const revoked = await act(admin, orgId, 'revoke', prefixOf(exposed));
    expect(revoked.body).toMatchObject({ result: 'revoked' });
    expect(await alive(exposed)).toBe(false);
    expect(await alive(sibling)).toBe(true);

    const audit = await api(admin, 'GET', `/api/orgs/${orgId}/token-exposure`);
    expect(audit.status, JSON.stringify(audit.body)).toBe(200);
    const events = audit.body.events as { act: string; result: string; accountId: string }[];
    expect(events.map((e) => [e.act, e.result, e.accountId])).toEqual([
      ['revoke', 'revoked', holderId],
      ['lookup', 'found', holderId],
    ]);
    for (const said of [found.body, revoked.body, audit.body]) {
      expect(JSON.stringify(said)).not.toContain(exposed);
    }
  });

  it('refuses a non-admin without naming the holder, and reaches no other organisation’s token', async () => {
    const refused = await act(holderSession, orgId, 'lookup', prefixOf(sibling));
    expect(refused.status, JSON.stringify(refused.body)).toBe(403);
    expect(JSON.stringify(refused.body)).not.toContain(holderId);

    const across = await act(admin, orgId, 'revoke', prefixOf(foreign));
    expect(across.body).toEqual({ result: 'no_match', token: null, matches: 0 });
    const reached = await act(admin, otherOrgId, 'revoke', prefixOf(foreign));
    expect(reached.status, JSON.stringify(reached.body)).toBe(403);
    const theirs = await act(otherAdmin, otherOrgId, 'lookup', prefixOf(foreign));
    expect(theirs.body).toMatchObject({ result: 'found', token: { revokedAt: null } });
  });

  it('refuses a whole token by name without echoing it', async () => {
    const whole = await act(admin, orgId, 'lookup', sibling);
    expect(whole.status, JSON.stringify(whole.body)).toBe(422);
    expect(whole.body.code).toBe('TOKEN_PREFIX_SHAPE');
    expect(JSON.stringify(whole.body)).not.toContain(sibling);
  });
});
