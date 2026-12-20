/**
 * ISS-1992 (REQ-137 BC-3): `PUT /api/issues/:id/criteria` with `dryRun: true` runs every check the
 * write runs and keeps nothing. Planted both ways: a breach is refused by the same name with the
 * flag as without it, and a clean list answers what it would have kept while the rows stay as they were.
 *
 * @direct-test-of packages/core/src/issues/criteria/service.ts
 * @direct-test-of packages/core/src/issues/criteria/routes.ts
 */

import { randomUUID } from 'node:crypto';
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
let token: string;
let issueId: string;

const liveStatements = async (): Promise<string[]> =>
  (
    (await db.execute(
      sql`SELECT statement FROM issue_criteria WHERE issue_id = ${issueId} AND retired_at IS NULL ORDER BY n`,
    )) as unknown as Array<{ statement: string }>
  ).map((r) => r.statement);

beforeEach(async () => {
  await truncateAll();
  const owner = await createTestUser({ verified: true });
  projectId = (await createTestProject(owner.id)).id;
  await addProjectMember(projectId, owner.id, 'admin');
  token = await userToken(owner.id);
  issueId = randomUUID();
  await db.execute(sql`
    INSERT INTO issues (id, project_id, iss_seq, title, status, created_by_id)
    VALUES (${issueId}, ${projectId}, 1, 'ISS-1', 'in_progress', ${owner.id})
  `);
});

describe('PUT /api/issues/:id/criteria with dryRun (ISS-1992)', () => {
  it('answers what it would keep and writes nothing', async () => {
    const real = await api(token, 'PUT', `/api/issues/${issueId}/criteria`, {
      criteria: [{ statement: 'First holds.' }],
    });
    expect(real.status).toBe(200);
    const dry = await api(token, 'PUT', `/api/issues/${issueId}/criteria`, {
      criteria: [{ statement: 'First holds.' }, { statement: 'Second holds.' }],
      dryRun: true,
    });
    expect(dry.status).toBe(200);
    expect(dry.body).toMatchObject({ dryRun: true, written: false });
    expect(await liveStatements()).toEqual(['First holds.']);
  });

  it('refuses a breach by the same name as the write, and writes nothing', async () => {
    const body = {
      criteria: [
        { n: 1, statement: 'One.' },
        { n: 1, statement: 'Same number.' },
      ],
    };
    const written = await api(token, 'PUT', `/api/issues/${issueId}/criteria`, body);
    expect(written.status).toBeGreaterThanOrEqual(400);
    const dry = await api(token, 'PUT', `/api/issues/${issueId}/criteria`, {
      ...body,
      dryRun: true,
    });
    expect(dry.status).toBe(written.status);
    expect(dry.body.code).toBe(written.body.code);
    expect(await liveStatements()).toEqual([]);
  });
});
