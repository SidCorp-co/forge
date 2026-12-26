import { sql } from 'drizzle-orm';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import { getStorage } from '../../src/integrations/index.js';
import { persistIssueAttachment } from '../../src/issues/attachment-service.js';
import { refusalCodeOf } from '../../src/lib/refusal.js';
import { createTestIssue, createTestProject, createTestUser } from '../helpers/factories.js';

/**
 * @direct-test-of packages/core/src/issues/attachment-service.ts
 */

let issueId = '';
let uploaderId = '';

beforeAll(async () => {
  const u = await createTestUser({ verified: true });
  uploaderId = u.id;
  const projectId = (await createTestProject(u.id)).id;
  issueId = (await createTestIssue(projectId, u.id, 1, { status: 'open', createdAt: new Date() }))
    .id;
}, 120_000);

afterEach(() => vi.restoreAllMocks());

const attach = (name: string) =>
  persistIssueAttachment({
    issueId,
    name,
    mime: 'text/plain',
    bytes: Buffer.from(`notes for ${name}\n`),
    uploaderId,
    uploaderAgency: 'agent',
  });

const rowsNamed = async (name: string) =>
  [
    ...(await db.execute<{ path: string }>(
      sql`SELECT path FROM issue_attachments WHERE issue_id = ${issueId} AND name = ${name}`,
    )),
  ].map((r) => r.path);

/** Whether some transaction holds the name lock the attachment's insert takes. */
const nameLockHeld = (name: string) =>
  db.transaction(async (tx) => {
    const [r] = [
      ...(await tx.execute<{ got: boolean }>(
        sql`SELECT pg_try_advisory_xact_lock(17::int4, hashtext(${`issue:${issueId}:${name}`})) AS got`,
      )),
    ];
    return r?.got !== true;
  });

describe('an issue attachment stores its file before any transaction opens (ISS-2094 criterion 2)', () => {
  it('a put slower than a transaction may stand idle runs with no transaction open, and attaches', async () => {
    const storage = getStorage();
    const put = storage.put.bind(storage);
    let heldDuringPut: boolean | null = null;
    vi.spyOn(storage, 'put').mockImplementation(async (key, bytes, mime) => {
      heldDuringPut = await nameLockHeld('slow.txt');
      return put(key, bytes, mime);
    });
    const row = await attach('slow.txt');
    expect(heldDuringPut).toBe(false);
    expect(await rowsNamed('slow.txt')).toHaveLength(1);
    expect(row.name).toBe('slow.txt');
  });

  it('refused: a put that fails leaves no row and says the upload failed', async () => {
    vi.spyOn(getStorage(), 'put').mockRejectedValueOnce(new Error('bucket down'));
    const err = await attach('lost.txt').catch((e: unknown) => e);
    expect(refusalCodeOf(err)).toBe('UPLOAD_FAILED');
    expect(String((err as Error).message)).toMatch(/upload failed/);
    expect(await rowsNamed('lost.txt')).toEqual([]);
  });

  it('refused: a name already taken is refused by name before anything is stored', async () => {
    await attach('twice.txt');
    const put = vi.spyOn(getStorage(), 'put');
    const err = await attach('twice.txt').catch((e: unknown) => e);
    expect(refusalCodeOf(err)).toBe('ATTACHMENT_NAME_TAKEN');
    expect(put).not.toHaveBeenCalled();
    expect(await rowsNamed('twice.txt')).toHaveLength(1);
  });

  it('a name taken while the file was stored is refused, and the stored file is deleted', async () => {
    const storage = getStorage();
    const put = storage.put.bind(storage);
    const del = vi.spyOn(storage, 'delete');
    let stored = '';
    vi.spyOn(storage, 'put').mockImplementation(async (key, bytes, mime) => {
      const got = await put(key, bytes, mime);
      stored = got.path;
      vi.mocked(storage.put).mockImplementation(put);
      await attach('raced.txt');
      return got;
    });
    const err = await attach('raced.txt').catch((e: unknown) => e);
    expect(refusalCodeOf(err)).toBe('ATTACHMENT_NAME_TAKEN');
    expect(del).toHaveBeenCalledWith(stored);
    expect(await rowsNamed('raced.txt')).toHaveLength(1);
  });
});
