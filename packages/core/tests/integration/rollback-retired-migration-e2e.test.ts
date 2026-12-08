/**
 * Migration 0716 (ISS-1682), run by drizzle's own migrator over project documents written while a
 * project could declare how a release is undone: each `rollback` is stripped as a revision Forge
 * writes itself and named in a NOTICE, and a document without one is left exactly as it was.
 */

import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  groundBefore,
  type MigrationDb,
  type MigrationGround,
} from '../helpers/migration-ground.js';

const TAG = '0716_a_release_is_never_undone';

let ground: MigrationGround;
let m: MigrationDb;
let userId: string;
let orgId: string;

beforeAll(async () => {
  ground = await groundBefore(TAG);
}, 120_000);

afterAll(async () => {
  await ground.drop();
});

beforeEach(async () => {
  m = await ground.fresh();
  userId = randomUUID();
  orgId = randomUUID();
  await m.sql`INSERT INTO users (id, email, password_hash, kind) VALUES (${userId}, ${`${userId}@forge.test`}, '!x', 'human')`;
  await m.sql`INSERT INTO organizations (id, slug, name, is_personal, created_by) VALUES (${orgId}, ${`org-${orgId.slice(0, 8)}`}, 'Org', false, ${userId})`;
});

afterEach(async () => {
  await m.drop();
});

async function projectWith(slug: string, extra: Record<string, unknown>) {
  const id = randomUUID();
  await m.sql`INSERT INTO projects (id, slug, name, org_id, created_by) VALUES (${id}, ${slug}, 'P', ${orgId}, ${userId})`;
  const document = { version: 1, project: { id, slug, name: 'P' }, ...extra };
  await m.sql`
    INSERT INTO project_config_documents (project_id, revision, document, updated_by, updated_at)
    VALUES (${id}, 4, ${m.sql.json(document)}, ${userId}, '2026-11-01T00:00:00Z')`;
  return { id };
}

async function stored(id: string) {
  const [row] = await m.sql<
    Array<{ revision: number; document: Record<string, unknown>; updated_by: string | null }>
  >`SELECT revision, document, updated_by FROM project_config_documents WHERE project_id = ${id}`;
  return row;
}

describe('a project document written while a release could be rolled back', () => {
  it('loses `rollback` as a revision Forge writes and names every document in the NOTICE', async () => {
    const a = await projectWith('shop', {
      rollback: { strategy: 'redeploy-previous' },
      workspace: { isolation: 'worktree' },
    });
    const notices: string[] = [];
    await m.migrate((n) => notices.push(n));
    const row = await stored(a.id);
    expect(row).toMatchObject({ revision: 5, updated_by: null });
    expect(row?.document).not.toHaveProperty('rollback');
    expect(row?.document.workspace).toEqual({ isolation: 'worktree' });
    const notice = notices.find((n) => n.startsWith('0716:'));
    expect(notice).toContain('1 project document(s)');
    expect(notice).toContain(`shop (${a.id}): rollback {"strategy": "redeploy-previous"} stripped`);
  });

  it('leaves a document without `rollback` exactly as it was', async () => {
    const plain = await projectWith('plain', { workspace: { isolation: 'worktree' } });
    const before = await stored(plain.id);
    const notices: string[] = [];
    await m.migrate((n) => notices.push(n));
    expect(await stored(plain.id)).toEqual(before);
    expect(notices.find((n) => n.startsWith('0716:'))).toContain('0 project document(s)');
  });
});
