/**
 * ISS-1597: a judge dry-runs a release range's migration reading on a made-up changed-file list.
 * `POST release-batches/range/dry-run` answers `migrations` and `unrecognisedMigrations` through the
 * reader `recordRange` uses (`range-migrations.ts`), and writes nothing: no range on a run, no tag,
 * no row.
 *
 * @direct-test-of packages/core/src/release-batch/range-migrations.ts
 * @direct-test-of packages/core/src/release-batch/range-dry-run.ts
 */

import { sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { api, userToken } from '../helpers/api.js';
import {
  addProjectMember,
  createTestProject,
  createTestUser,
  truncateAll,
} from '../helpers/factories.js';

let projectId: string;
let owner = '';
let outsider = '';

beforeEach(async () => {
  await truncateAll();
  const ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  owner = await userToken(ownerId);
  outsider = await userToken((await createTestUser({ verified: true })).id);
  const member = await createTestUser({ verified: true });
  await addProjectMember(projectId, member.id, 'member');
});

const DRY = '/release-batches/range/dry-run';
const post = (token: string, body: unknown) =>
  api(token, 'POST', `/api/projects/${projectId}${DRY}`, body);

/** Every public table's row count and a hash of its content, so a write of any kind shows. */
async function world(): Promise<Record<string, string>> {
  const tables = await db.execute(
    sql`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY 1`,
  );
  const out: Record<string, string> = {};
  for (const row of tables as unknown as Array<{ table_name: string }>) {
    const r = await db.execute(
      sql.raw(
        `SELECT count(*)::text AS n, coalesce(md5(string_agg(t::text, '' ORDER BY t::text)), '') AS h FROM "${row.table_name}" t`,
      ),
    );
    const first = (r as unknown as Array<{ n: string; h: string }>)[0];
    out[row.table_name] = `${first?.n}:${first?.h}`;
  }
  return out;
}

describe('a release range dry run (ISS-1597)', () => {
  it('lists a Prisma migration under migrations and names a migration-like path it does not recognise', async () => {
    const before = await world();
    const res = await post(owner, {
      changes: [
        { path: 'prisma/migrations/20261204101500_add_sites/migration.sql', change: 'added' },
        { path: 'db/migrations/001_init.sql', change: 'added' },
        { path: 'packages/core/drizzle/migrations/0001_x.sql', change: 'added' },
        { path: 'README.md', change: 'changed' },
      ],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({
      migrations: ['prisma/migrations/20261204101500_add_sites/migration.sql'],
      unrecognisedMigrations: ['db/migrations/001_init.sql'],
    });
    // it wrote nothing: no row of any table changed, so no range on a run and no tag
    expect(await world()).toEqual(before);
  });

  it('names Rails, Flyway and Alembic paths and a changed Prisma migration through the same classifier', async () => {
    const odd = [
      'alembic/versions/abc123_add_users.py',
      'db/migrate/20261204101500_add_users.rb',
      'prisma/migrations/20261101_old/migration.sql',
      'src/main/resources/db/migration/V1__init.sql',
    ];
    const res = await post(owner, {
      changes: [
        ...odd.map((path) => ({ path, change: path.startsWith('prisma') ? 'removed' : 'added' })),
      ],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ migrations: [], unrecognisedMigrations: odd });
  });

  it('answers empty lists for a change list that touches no migration', async () => {
    const res = await post(owner, { changes: [{ path: 'src/a.ts', change: 'changed' }] });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ migrations: [], unrecognisedMigrations: [] });
  });

  it('refuses a malformed body by name, naming the valid shape', async () => {
    const res = await post(owner, { paths: ['db/migrations/001_init.sql'] });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('RELEASE_RANGE_DRY_RUN_SHAPE');
    expect(JSON.stringify(res.body)).toContain('changes');
    const bad = await post(owner, { changes: [{ path: 'a.sql', change: 'moved' }] });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).toContain('RELEASE_RANGE_DRY_RUN_SHAPE');
  });

  it('is refused to someone outside the project', async () => {
    const res = await post(outsider, { changes: [] });
    expect([403, 404]).toContain(res.status);
  });
});
