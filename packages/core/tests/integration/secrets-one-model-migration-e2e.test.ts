/**
 * Migration 0791, run by drizzle's own migrator over the rows a deploy can find (ISS-2143, REQ-146
 * BC-5): every project secret outside scope `var` becomes a sensitive variable keyed
 * `secret://<scope>/<name>` over the row that already holds its value. Count and one digest over each
 * secret's stored bytes are equal before and after (the migration itself aborts on a difference, and
 * names the count and digest in its notice); the stored bytes are untouched, so the testing and acting
 * doors read what they read before; the fingerprint is the last audited one, or `unrecorded` where no
 * audit row kept one; an environment variable's own value row is left alone.
 * Planted red by deleting the INSERT from the migration: the DO block aborts naming the first secret
 * with no variable; and by inserting with `type = 'plain'`: the same block aborts, the key and type
 * being part of what it counts.
 *
 * @direct-test-of packages/core/drizzle/migrations/0791_a_project_secret_is_a_sensitive_value_in_the_one_variables_store.sql
 */

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  groundBefore,
  type MigrationDb,
  type MigrationGround,
} from '../helpers/migration-ground.js';

const TAG = '0791_a_project_secret_is_a_sensitive_value_in_the_one_variables_store';

let ground: MigrationGround;
let m: MigrationDb;
let userId: string;
let orgId: string;

beforeAll(async () => {
  ground = await groundBefore(TAG);
}, 120_000);

beforeEach(async () => {
  m = await ground.fresh();
  userId = randomUUID();
  orgId = randomUUID();
  await m.sql`INSERT INTO users (id, email, password_hash, kind) VALUES (${userId}, ${`${userId}@forge.test`}, '!x', 'agent')`;
  await m.sql`INSERT INTO organizations (id, slug, name, is_personal, created_by) VALUES (${orgId}, ${`org-${orgId.slice(0, 8)}`}, 'Org', false, ${userId})`;
}, 120_000);

afterEach(async () => {
  await m.drop();
});

afterAll(async () => {
  await ground.drop();
});

async function project(): Promise<string> {
  const id = randomUUID();
  await m.sql`INSERT INTO projects (id, slug, name, org_id, created_by) VALUES (${id}, ${`p-${id.slice(0, 8)}`}, 'P', ${orgId}, ${userId})`;
  return id;
}

const md5 = (b: Buffer) => createHash('md5').update(b).digest('hex');

async function secret(projectId: string, scope: string, name: string): Promise<Buffer> {
  const valueEnc = randomBytes(48);
  await m.sql`INSERT INTO project_secrets (project_id, scope, name, value_enc) VALUES (${projectId}, ${scope}, ${name}, ${valueEnc})`;
  return valueEnc;
}

async function audited(projectId: string, ref: string, fingerprints: string[]) {
  for (const [i, f] of fingerprints.entries()) {
    await m.sql`
      INSERT INTO project_variable_events (project_id, act, key, new_fingerprint, at)
      VALUES (${projectId}, ${i === 0 ? 'created' : 'updated'}, ${`secret://${ref}`}, ${f}, now() + ${i} * interval '1 minute')`;
  }
}

const held = (projectId: string) =>
  m.sql<
    {
      key: string;
      type: string;
      environment: string | null;
      protected: boolean;
      secret_scope: string;
      secret_name: string;
      fingerprint: string;
      value_md5: string;
    }[]
  >`
    SELECT v.key, v.type, v.environment, v.protected, v.secret_scope, v.secret_name, v.fingerprint, md5(s.value_enc) AS value_md5
      FROM project_variables v
      JOIN project_secrets s ON s.project_id = v.project_id AND s.scope = v.secret_scope AND s.name = v.secret_name
     WHERE v.project_id = ${projectId} ORDER BY v.key`;

describe('0791: every project secret becomes a sensitive value with nothing lost', () => {
  it('holds each secret as a secret-typed variable over its own stored bytes, counted and digested equal', async () => {
    const p = await project();
    const other = await project();
    const a = await secret(p, 'test-store', 'docs-key');
    const b = await secret(p, 'dev', 'qa');
    const c = await secret(other, 'dev', 'qa');
    await audited(p, 'dev/qa', ['fp-first', 'fp-last']);
    await audited(other, 'dev/qa', ['fp-other']);

    const notices: string[] = [];
    await m.migrate((n) => notices.push(n));

    expect(await held(p)).toEqual([
      {
        key: 'secret://dev/qa',
        type: 'secret',
        environment: null,
        protected: false,
        secret_scope: 'dev',
        secret_name: 'qa',
        fingerprint: 'fp-last',
        value_md5: md5(b),
      },
      {
        key: 'secret://test-store/docs-key',
        type: 'secret',
        environment: null,
        protected: false,
        secret_scope: 'test-store',
        secret_name: 'docs-key',
        fingerprint: 'unrecorded',
        value_md5: md5(a),
      },
    ]);
    expect((await held(other)).map((r) => [r.key, r.fingerprint, r.value_md5])).toEqual([
      ['secret://dev/qa', 'fp-other', md5(c)],
    ]);
    // the bytes the testing and acting doors read are the bytes that were there
    const [bytes] = await m.sql<{ value_enc: Buffer }[]>`
      SELECT value_enc FROM project_secrets WHERE project_id = ${p} AND scope = 'dev' AND name = 'qa'`;
    expect(Buffer.compare(bytes?.value_enc as Buffer, b)).toBe(0);
    expect(notices.some((n) => n.includes('3 secrets moved'))).toBe(true);
  });

  it('leaves an environment variable and its value row as they were, and moves no `var` row', async () => {
    const p = await project();
    const id = randomUUID();
    const name = `v-${id.replaceAll('-', '')}`;
    await secret(p, 'var', name);
    await m.sql`
      INSERT INTO project_variables (id, project_id, key, environment, type, protected, secret_scope, secret_name, fingerprint)
      VALUES (${id}, ${p}, 'DATABASE_URL', NULL, 'secret', false, 'var', ${name}, 'fp-var')`;
    await secret(p, 'dev', 'qa');

    await m.migrate();

    const all = await m.sql<{ key: string; secret_scope: string }[]>`
      SELECT key, secret_scope FROM project_variables WHERE project_id = ${p} ORDER BY key`;
    expect(all).toEqual([
      { key: 'DATABASE_URL', secret_scope: 'var' },
      { key: 'secret://dev/qa', secret_scope: 'dev' },
    ]);
  });

  it('moves nothing and passes where the project holds no secret', async () => {
    await project();
    await m.migrate();
    const [n] = await m.sql<{ n: string }[]>`SELECT count(*)::text AS n FROM project_variables`;
    expect(n?.n).toBe('0');
  });

  it('keeps the shape an environment variable has to have: a key outside both shapes, or a named secret that is plain, is refused', async () => {
    const p = await project();
    await secret(p, 'dev', 'qa');
    await m.migrate();
    await expect(
      m.sql`INSERT INTO project_variables (project_id, key, type, protected, secret_scope, secret_name, fingerprint)
            VALUES (${p}, 'not a key', 'secret', false, 'dev', 'qa', 'x')`,
    ).rejects.toThrow(/project_variables_key_chk|project_variables_value_uq/);
    await expect(
      m.sql`UPDATE project_variables SET type = 'plain' WHERE project_id = ${p}`,
    ).rejects.toThrow(/project_variables_secret_scope_chk/);
  });
});
