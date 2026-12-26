/**
 * @direct-test-of packages/core/src/issues/attachment-service.ts
 * @direct-test-of packages/core/patches/postgres@3.4.9.patch
 */

import { sql } from 'drizzle-orm';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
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

/** Collects uncaught exceptions while `fn` runs, putting the process's own listeners back after. */
async function catchingUncaught(fn: () => Promise<void>): Promise<unknown[]> {
  const uncaught: unknown[] = [];
  const saved = process.listeners('uncaughtException');
  process.removeAllListeners('uncaughtException');
  process.on('uncaughtException', (err) => uncaught.push(err));
  try {
    await fn();
    await new Promise((r) => setTimeout(r, 300));
  } finally {
    process.removeAllListeners('uncaughtException');
    for (const fn of saved) process.on('uncaughtException', fn);
  }
  return uncaught;
}

describe('a connection reset while a transaction is open', () => {
  it('rejects the next write by name and raises no uncaught exception', async () => {
    let failure: unknown = null;
    const uncaught = await catchingUncaught(async () => {
      failure = await db
        .transaction(async (tx) => {
          await tx.execute(sql`SELECT 1`);
          await resetOpenTransactions();
          await new Promise((r) => setTimeout(r, 200));
          await tx.execute(sql`SELECT ${'a'.repeat(4 * 1024 * 1024)}::text AS big`);
        })
        .then(
          () => null,
          (err: unknown) => err,
        );
    });
    expect(uncaught.map(String)).toEqual([]);
    expect(failure).toMatchObject({ code: expect.stringMatching(/^CONNECTION_/) });
  });

  // ISS-2094: the upload's put runs before its transaction opens, so a reset during it costs nothing
  it('leaves an attachment whose put saw the reset attached', async () => {
    const { persistIssueAttachment } = await import('../../src/issues/attachment-service.js');
    seq += 1;
    const issue = await createTestIssue(projectId, userId, seq, {
      status: 'open',
      createdAt: new Date(),
    });
    const put = vi.spyOn(LocalFsStorage.prototype, 'put').mockImplementation(async (key) => {
      await resetOpenTransactions();
      await new Promise((r) => setTimeout(r, 200));
      return { path: key };
    });
    let attached: { name: string } | null = null;
    try {
      const uncaught = await catchingUncaught(async () => {
        attached = await persistIssueAttachment({
          issueId: issue.id,
          name: 'big.txt',
          mime: 'text/plain',
          bytes: Buffer.alloc(4 * 1024 * 1024, 'a'),
          uploaderId: userId,
          uploaderAgency: 'human',
        });
      });
      expect(uncaught.map(String)).toEqual([]);
      expect(attached).toMatchObject({ name: 'big.txt' });
    } finally {
      put.mockRestore();
    }
  });
});
