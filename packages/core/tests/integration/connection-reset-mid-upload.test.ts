/**
 * @direct-test-of packages/core/src/issues/attachment-service.ts
 * @direct-test-of packages/core/patches/postgres@3.4.9.patch
 */

import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { LocalFsStorage } from '../../src/integrations/storage/local-fs.js';
import { CONNECTION_NAMES } from '../../src/lib/connection-budget.js';
import { createTestIssue, createTestProject, createTestUser } from '../helpers/factories.js';

let killer: postgres.Sql;
let userId = '';
let projectId = '';
let seq = 0;

beforeAll(async () => {
  await import('../../src/index.js');
  killer = postgres(process.env.DATABASE_URL as string, { max: 1, onnotice: () => {} });
  const user = await createTestUser({ verified: true });
  userId = user.id;
  projectId = (await createTestProject(user.id)).id;
}, 120_000);

afterAll(async () => {
  await killer.end({ timeout: 5 });
});

async function resetOpenTransactions(): Promise<void> {
  await killer`
    select pg_terminate_backend(pid) from pg_stat_activity
    where datname = current_database() and application_name = ${CONNECTION_NAMES.queries}
      and state like 'idle in transaction%'`;
}

describe('a connection reset while an upload transaction is open', () => {
  it('rejects the upload by name and raises no uncaught exception', async () => {
    const { persistIssueAttachment } = await import('../../src/issues/attachment-service.js');
    seq += 1;
    const issue = await createTestIssue(projectId, userId, seq, {
      status: 'open',
      createdAt: new Date(),
    });
    const uncaught: unknown[] = [];
    const saved = process.listeners('uncaughtException');
    process.removeAllListeners('uncaughtException');
    process.on('uncaughtException', (err) => uncaught.push(err));
    const put = vi.spyOn(LocalFsStorage.prototype, 'put').mockImplementation(async (key) => {
      await resetOpenTransactions();
      await new Promise((r) => setTimeout(r, 200));
      return { path: key };
    });
    try {
      const failure = await persistIssueAttachment({
        issueId: issue.id,
        name: 'big.txt',
        mime: 'text/plain',
        bytes: Buffer.alloc(4 * 1024 * 1024, 'a'),
        uploaderId: userId,
        uploaderAgency: 'human',
      }).then(
        () => null,
        (err: unknown) => err,
      );
      await new Promise((r) => setTimeout(r, 300));
      expect(uncaught.map(String)).toEqual([]);
      expect(failure).toMatchObject({ code: expect.stringMatching(/^CONNECTION_/) });
    } finally {
      put.mockRestore();
      process.removeAllListeners('uncaughtException');
      for (const fn of saved) process.on('uncaughtException', fn);
    }
  });
});
