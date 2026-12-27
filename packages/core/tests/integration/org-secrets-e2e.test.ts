/**
 * A secret several projects of one org share is stored once by an org admin and read by each project
 * that declares it, at the project value doors, every reveal audited on the consuming project
 * (REQ-155). Against real Postgres.
 *
 * @direct-test-of packages/core/src/project-config/org-secrets.ts
 * @direct-test-of packages/core/src/project-config/org-secrets-store.ts
 * @direct-test-of packages/core/src/project-config/org-secret-routes.ts
 */

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
});

import { mintPat } from '../../src/credentials/pat.js';
import { db } from '../../src/db/client.js';
import { ensureMasterSession } from '../../src/devices/index.js';
import { scrubSessionSecrets } from '../../src/jobs/index.js';
import { actingSecretRefsOfSession } from '../../src/project-config/index.js';
import { api, userToken } from '../helpers/api.js';
import { createTestUser, rows } from '../helpers/factories.js';
import {
  acting,
  declarationDoor,
  declare,
  declareActing,
  events,
  everythingKept,
  FIRST,
  joinOrg,
  listed,
  log,
  NAME,
  ok,
  orgDoor,
  REF,
  readValue,
  refusedAs,
  reveal,
  reveals,
  SCOPE,
  SECOND,
  seedOrgSecretWorld,
  shared,
  sharedRow,
  store,
  variables,
  world,
} from '../helpers/org-secrets-world.js';

beforeEach(seedOrgSecretWorld);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('a secret stored once at org scope', () => {
  it('c1: two declaring projects read the one value, entered once and copied nowhere', async () => {
    await shared();
    expect(await readValue(world.a)).toBe(FIRST);
    expect(await readValue(world.b)).toBe(FIRST);
    expect(await rows(sql`SELECT 1 FROM project_secrets`)).toEqual([]);
    expect(await rows(sql`SELECT 1 FROM org_secrets`)).toHaveLength(1);
  });

  it('c2: a person without org-admin authority writes nothing, though admin of a declaring project', async () => {
    await shared();
    for (const [token, code] of [
      [world.projectAdmin, 'PERMISSION_FORBIDDEN'],
      [world.member, 'FORBIDDEN'],
    ] as const) {
      await refusedAs(store(SECOND, token), 403, code);
      await refusedAs(api(token, 'DELETE', orgDoor()), 403, code);
      await refusedAs(api(token, 'PUT', orgDoor(SCOPE, 'another'), { value: SECOND }), 403, code);
    }
    await refusedAs(store(SECOND, world.agent), 403, 'PAT_ACCOUNT_ROUTE');
    const agentAdmin = (await createTestUser({ kind: 'agent' })).id;
    await joinOrg(agentAdmin, world.orgId, 'admin');
    const unfenced = await mintPat({
      userId: agentAdmin,
      name: 'agent-admin',
      permissions: ['*'],
      grantEpoch: 5,
    });
    await refusedAs(store(SECOND, unfenced.plaintext), 403, 'ORG_SECRET_AGENT_REFUSED');
    expect(await readValue(world.a)).toBe(FIRST);
  });

  it('c3: a project of the org that has not declared it is refused, naming it or not', async () => {
    await shared();
    expect((await listed(world.undeclared)).map((v) => v.ref)).toEqual([]);
    const declared = await sharedRow(world.a);
    await refusedAs(reveal(world.undeclared, declared.id), 404, 'VARIABLE_NOT_FOUND');
    await declareActing(world.undeclared, ['master']);
    await ensureMasterSession({ deviceId: world.box, projectId: world.undeclared, name: 'master' });
    const said = await refusedAs(acting(world.undeclared), 404, 'ACTING_SECRET_VALUE_MISSING');
    expect(said).toContain(REF);
  });

  it('c4: a project of another org obtains it neither by declaring nor by name', async () => {
    await shared();
    expect(await refusedAs(declare(world.foreign), 404, 'ORG_SECRET_NOT_FOUND')).toContain(REF);
    await declareActing(world.foreign, ['master']);
    await ensureMasterSession({ deviceId: world.box, projectId: world.foreign, name: 'master' });
    expect(await refusedAs(acting(world.foreign), 404, 'ACTING_SECRET_VALUE_MISSING')).toContain(
      REF,
    );
  });

  it('c4: a declaring project moved to another org reads nothing of the one it left', async () => {
    await shared();
    const { id } = await sharedRow(world.a);
    const [other] = await rows<{ org_id: string }>(
      sql`SELECT org_id FROM projects WHERE id = ${world.foreign}`,
    );
    await db.execute(sql`UPDATE projects SET org_id = ${other?.org_id} WHERE id = ${world.a}`);
    expect((await listed(world.a)).map((v) => v.ref)).toEqual([]);
    await refusedAs(reveal(world.a, id), 404, 'VARIABLE_NOT_FOUND');
  });

  it('c5: a replacement is what every declaring project reads next, with no project edit', async () => {
    await shared();
    const before = await sharedRow(world.a);
    await ok(store(SECOND));
    expect(await readValue(world.a)).toBe(SECOND);
    expect(await readValue(world.b)).toBe(SECOND);
    expect((await sharedRow(world.a)).id).toBe(before.id);
  });

  it('c6: a removed declaration refuses that project alone', async () => {
    await shared();
    const { id } = await sharedRow(world.a);
    await ok(api(world.projectAdmin, 'DELETE', declarationDoor(world.a)));
    await refusedAs(reveal(world.a, id), 404, 'VARIABLE_NOT_FOUND');
    await declareActing(world.a, ['master']);
    await ensureMasterSession({ deviceId: world.box, projectId: world.a, name: 'master' });
    await refusedAs(acting(world.a), 404, 'ACTING_SECRET_VALUE_MISSING');
    expect(await readValue(world.b)).toBe(FIRST);
    await refusedAs(
      api(world.projectAdmin, 'DELETE', declarationDoor(world.a)),
      404,
      'ORG_SECRET_NOT_DECLARED',
    );
  });
});

describe('who reads it, and what is recorded', () => {
  it('c7: it is listed masked, beside the project values, in every ordinary read', async () => {
    await shared();
    await ok(
      api(world.projectAdmin, 'POST', variables(world.a), {
        key: 'LOG_LEVEL',
        value: 'debug',
        type: 'plain',
        environment: null,
        protected: false,
      }),
    );
    for (const token of [world.projectAdmin, world.member]) {
      const read = await listed(world.a, token);
      expect(read.map((v) => v.key).sort()).toEqual(['LOG_LEVEL', REF]);
      expect(read.find((v) => v.key === REF)).toMatchObject({
        ref: `${SCOPE}/${NAME}`,
        sensitive: true,
        shared: true,
        value: null,
      });
      expect(JSON.stringify(read)).not.toContain(FIRST);
    }
    const orgList = await ok(api(world.orgAdmin, 'GET', `/api/orgs/${world.orgId}/secrets`));
    expect(JSON.stringify(orgList)).not.toContain(FIRST);
  });

  it('c8: a project admin reveals it at the project Reveal door; a person without the role does not', async () => {
    await shared();
    const { id } = await sharedRow(world.a);
    await refusedAs(reveal(world.a, id, world.member), 403, 'PERMISSION_FORBIDDEN');
    const stranger = await userToken((await createTestUser({ verified: true })).id);
    expect((await reveal(world.a, id, stranger)).status).toBe(403);
    expect(await reveals(world.a)).toEqual([]);
    const res = await reveal(world.a, id);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.body).toMatchObject({ key: REF, value: FIRST });
  });

  it("c8: a declaration is env.manage's act, and no project write changes the shared value", async () => {
    await shared();
    await refusedAs(declare(world.undeclared, world.member), 403, 'PERMISSION_FORBIDDEN');
    await refusedAs(declare(world.a, world.agent), 403, 'ORG_SECRET_AGENT_REFUSED');
    const { id } = await sharedRow(world.a);
    await refusedAs(
      api(world.projectAdmin, 'PUT', `${variables(world.a)}/${id}`, {
        baseVersion: 1,
        value: SECOND,
      }),
      409,
      'VARIABLE_SHARED_SECRET',
    );
    await refusedAs(
      api(world.projectAdmin, 'DELETE', `${variables(world.a)}/${id}?baseVersion=1`),
      409,
      'VARIABLE_SHARED_SECRET',
    );
  });

  it('c9: an agent reads it only through the acting declaration, as the master it names', async () => {
    await shared();
    const { id } = await sharedRow(world.a);
    await refusedAs(reveal(world.a, id, world.agent), 403, 'VARIABLE_VALUE_AGENT_REFUSED');
    await ensureMasterSession({ deviceId: world.box, projectId: world.a, name: 'master' });
    await refusedAs(acting(world.a), 404, 'ACTING_SECRET_NOT_DECLARED');
    await declareActing(world.a, ['runs']);
    await refusedAs(acting(world.a), 403, 'ACTING_SECRET_READER_NOT_NAMED');
    await declareActing(world.a, ['master']);
    await refusedAs(acting(world.a, undefined, world.projectAdmin), 403, 'FORBIDDEN');
    const res = await acting(world.a);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ secret: REF, value: FIRST });
    const run = await ok<{ variables: unknown[] }>(
      api(world.boxToken, 'GET', `/api/jobs/self/variables/production?project=${world.a}`),
    );
    expect(run.variables).toEqual([]);
  });

  it('c9: what a session read of it is scrubbed from what it posts, after the declaration goes', async () => {
    await shared();
    const { sessionId } = await ensureMasterSession({
      deviceId: world.box,
      projectId: world.a,
      name: 'master',
    });
    await declareActing(world.a, ['master']);
    await ok(acting(world.a));
    await ok(api(world.projectAdmin, 'DELETE', declarationDoor(world.a)));
    const said = await scrubSessionSecrets(
      { id: randomUUID(), jobIds: [], read: await actingSecretRefsOfSession(sessionId) },
      { text: `the key is ${FIRST}` },
    );
    expect(said.text).not.toContain(FIRST);
  });

  it('c10: two reveals by one project and one by the other are counted to each', async () => {
    await shared();
    await readValue(world.a);
    await readValue(world.a);
    await readValue(world.b);
    expect(await reveals(world.a)).toHaveLength(2);
    expect(await reveals(world.b)).toHaveLength(1);
    expect(await reveals(world.undeclared)).toEqual([]);
  });

  it('c11: a reveal row names the secret, project, reader, time and source, never the value', async () => {
    await shared();
    const { id } = await sharedRow(world.a);
    await ok(
      api(world.projectAdmin, 'POST', `${variables(world.a)}/${id}/reveal`, undefined, {
        'user-agent': 'Judge/1.0',
      }),
    );
    await declareActing(world.a, ['master']);
    await ensureMasterSession({ deviceId: world.box, projectId: world.a, name: 'master' });
    await ok(acting(world.a));
    const [byPerson] = await reveals(world.a);
    expect(byPerson).toMatchObject({ key: REF, actor: world.projectAdminId, agency: 'human' });
    expect(String(byPerson?.detail.from)).toContain('Judge/1.0');
    expect(byPerson?.at).toBeTruthy();
    const byAgent = (await events(world.a)).find((e) => e.act === 'delivered');
    expect(byAgent).toMatchObject({ key: REF, agency: 'agent' });
    expect(byAgent?.detail).toMatchObject({ acting: { reader: 'master', box: world.box } });
    const owned = await rows<{ project_id: string }>(
      sql`SELECT DISTINCT project_id FROM project_variable_events WHERE act IN ('revealed','delivered')`,
    );
    expect(owned).toEqual([{ project_id: world.a }]);
    expect(await everythingKept()).not.toContain(FIRST);
    expect(log.lines.join('\n')).not.toContain(FIRST);
  });

  it('c12: each change is a row naming who, when and which, with neither value', async () => {
    await ok(store(FIRST));
    await ok(store(SECOND));
    await ok(api(world.orgAdmin, 'DELETE', orgDoor()));
    const audit = await ok<{ events: Record<string, unknown>[] }>(
      api(world.orgAdmin, 'GET', `/api/orgs/${world.orgId}/secrets/events`),
    );
    expect(audit.events.map((e) => [e.act, e.ref, e.actor])).toEqual([
      ['deleted', REF, world.orgAdminId],
      ['updated', REF, world.orgAdminId],
      ['created', REF, world.orgAdminId],
    ]);
    expect(audit.events.every((e) => typeof e.at === 'string')).toBe(true);
    for (const value of [FIRST, SECOND]) {
      expect(JSON.stringify(audit)).not.toContain(value);
      expect(await everythingKept()).not.toContain(value);
      expect(log.lines.join('\n')).not.toContain(value);
    }
    await refusedAs(
      api(world.projectAdmin, 'GET', `/api/orgs/${world.orgId}/secrets/events`),
      403,
      'PERMISSION_FORBIDDEN',
    );
  });
});

describe('refused by name, never shadowed', () => {
  it('keeps a declared secret, a project value of the same name and a reserved scope apart', async () => {
    await shared();
    expect(
      await refusedAs(api(world.orgAdmin, 'DELETE', orgDoor()), 409, 'ORG_SECRET_DECLARED'),
    ).toContain(world.a);
    await refusedAs(
      api(
        world.projectAdmin,
        'PUT',
        `/api/projects/${world.a}/variables/secrets/${SCOPE}/${NAME}`,
        {
          value: SECOND,
        },
      ),
      422,
      'SECRET_NAME_SHARED',
    );
    await ok(
      api(
        world.projectAdmin,
        'PUT',
        `/api/projects/${world.undeclared}/variables/secrets/${SCOPE}/${NAME}`,
        {
          value: 'this-project-keeps-its-own-value',
        },
      ),
    );
    await refusedAs(declare(world.undeclared), 409, 'ORG_SECRET_NAME_HELD');
    await refusedAs(
      api(world.orgAdmin, 'PUT', orgDoor('var', 'x'), { value: SECOND }),
      422,
      'ORG_SECRET_SCOPE_RESERVED',
    );
    await refusedAs(store('short'), 422, 'ORG_SECRET_TOO_SHORT');
  });

  it('refuses a value of blanks alone at the shared write and at the project write (ISS-2315)', async () => {
    const blanks = ' \t\n     ';
    await refusedAs(store(blanks), 422, 'ORG_SECRET_BLANK');
    const own = `/api/projects/${world.a}/variables/secrets/${SCOPE}/${NAME}`;
    await refusedAs(
      api(world.projectAdmin, 'PUT', own, { value: blanks }),
      422,
      'SECRET_VALUE_BLANK',
    );
  });
});
