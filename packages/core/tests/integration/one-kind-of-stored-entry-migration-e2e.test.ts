// @direct-test-of packages/core/drizzle/migrations/0972_a_stored_value_is_secret_or_it_is_not.sql

import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  groundBefore,
  type MigrationDb,
  type MigrationGround,
} from '../helpers/migration-ground.js';

let ground: MigrationGround;
let m: MigrationDb;

beforeAll(async () => {
  ground = await groundBefore('0972_a_stored_value_is_secret_or_it_is_not');
  m = await ground.fresh();
}, 120_000);

afterAll(async () => {
  await m.drop();
  await ground.drop();
});

describe('ISS-2407: type becomes the secret flag, and no stored value changes', () => {
  it('keeps plain plain, and makes a secret and a file secret', async () => {
    const user = randomUUID();
    const org = randomUUID();
    const project = randomUUID();
    await m.sql`INSERT INTO users (id, email, password_hash, kind) VALUES (${user}, ${`${user}@forge.test`}, '!x', 'agent')`;
    await m.sql`INSERT INTO organizations (id, slug, name, is_personal, created_by) VALUES (${org}, 'org-flag', 'Org', false, ${user})`;
    await m.sql`INSERT INTO projects (id, slug, name, org_id, created_by) VALUES (${project}, 'p-flag', 'P', ${org}, ${user})`;
    for (const [key, type] of [
      ['PLAIN', 'plain'],
      ['SECRET', 'secret'],
      ['CERT', 'file'],
    ] as const) {
      const name = `v-${key.toLowerCase()}`;
      await m.sql`INSERT INTO project_secrets (project_id, scope, name, value_enc) VALUES (${project}, 'var', ${name}, ${randomBytes(48)})`;
      await m.sql`
        INSERT INTO project_variables (project_id, key, type, protected, secret_name, fingerprint)
        VALUES (${project}, ${key}, ${type}, false, ${name}, ${`fp-${key}`})`;
    }

    await m.migrate();

    const held = await m.sql<{ key: string; secret: boolean; fingerprint: string }[]>`
      SELECT key, secret, fingerprint FROM project_variables ORDER BY key`;
    expect(held).toEqual([
      { key: 'CERT', secret: true, fingerprint: 'fp-CERT' },
      { key: 'PLAIN', secret: false, fingerprint: 'fp-PLAIN' },
      { key: 'SECRET', secret: true, fingerprint: 'fp-SECRET' },
    ]);
  });
});
