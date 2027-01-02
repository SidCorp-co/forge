import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import {
  closeWorld,
  type Doc,
  type Reply,
  requester,
  startQueue,
  testEnv,
} from '../helpers/ecosystem-world.js';
import {
  bindTestRunner,
  createTestDevice,
  createTestProject,
  createTestUser,
} from '../helpers/factories.js';

// ISS-737: closing a run gave its tree back and left the issue claim its run took (`forge claim`,
// under the id its tree held) live for the claim's whole duration, so the next run on the issue was
// refused on every write (catalog-fe ISS-39, adminhub-api ISS-32). The box names the id on the
// close; an `ended` close gives back what that id holds, and what the run's own ids hold, nothing else.
//
// @direct-test-of packages/core/src/issues/run-claim-release.ts

let say: (method: string, path: string, body?: unknown) => Promise<Reply>;
let projectId = '';
let deviceId = '';
const ids: Record<number, string> = {};

async function issue(seq: number, ownerId: string): Promise<void> {
  const [row] = (await db.execute(sql`
    INSERT INTO issues (project_id, iss_seq, title, status, created_by_id)
    VALUES (${projectId}, ${seq}, ${`issue ${seq}`}, 'open', ${ownerId})
    RETURNING id
  `)) as unknown as Array<{ id: string }>;
  ids[seq] = String(row?.id);
}

/** A claim as the plugin's `forge claim` writes it, from this box. */
async function claim(seq: number, holder: string, from: string | null = deviceId): Promise<void> {
  const lease = {
    holder,
    agent: 'claude',
    pid: '4242',
    renewedAt: new Date().toISOString(),
    minutes: 90,
  };
  await db.execute(sql`
    INSERT INTO issue_work_state (issue_id, lease, lease_device_id)
    VALUES (${ids[seq]}, ${JSON.stringify(lease)}::jsonb, ${from})
    ON CONFLICT (issue_id) DO UPDATE SET lease = EXCLUDED.lease, lease_device_id = EXCLUDED.lease_device_id
  `);
}

async function leaseOf(seq: number): Promise<Doc | null> {
  const rows = (await db.execute(
    sql`SELECT lease FROM issue_work_state WHERE issue_id = ${ids[seq]}`,
  )) as unknown as Array<{ lease: Doc | null }>;
  return rows[0]?.lease ?? null;
}

async function openRun(seq: number, runId: string = crypto.randomUUID()): Promise<string> {
  const r = await say('POST', '/api/devices/me/run-sessions', {
    projectId,
    runId,
    issueKeys: [`ISS-${seq}`],
    name: `ISS-${seq}`,
  });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  const id = (r.json as Doc).sessionId ?? (r.json as Doc).id;
  expect(typeof id).toBe('string');
  return id as string;
}

const close = (session: string, body: Doc) =>
  say('POST', `/api/devices/me/run-sessions/${session}/close`, body);

beforeAll(async () => {
  testEnv();
  const { app } = await import('../../src/index.js');
  await startQueue();
  const { mintPat } = await import('../../src/credentials/pat.js');
  const ownerId = (await createTestUser({ verified: true })).id;
  projectId = (await createTestProject(ownerId)).id;
  deviceId = await createTestDevice(ownerId);
  await bindTestRunner(projectId, deviceId);
  for (const seq of [1, 2, 3, 4, 5, 6, 7]) await issue(seq, ownerId);
  const box = (
    await mintPat({
      permissions: ['*'],
      userId: ownerId,
      name: 'box',
      deviceId,
      projectIds: [projectId],
    })
  ).plaintext;
  const as = requester(app, { box }) as (
    who: 'box',
    method: string,
    path: string,
    body?: unknown,
  ) => Promise<Reply>;
  say = (method, path, body) => as('box', method, path, body);
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

describe('closing a run gives back the claims its id held', () => {
  it('frees the claim at once, marked as the run closing, and the next run takes it', async () => {
    const session = await openRun(1);
    await claim(1, 'iss-1-5c7c8139');
    const r = await close(session, { outcome: 'ended', claimHolders: ['iss-1-5c7c8139'] });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect(await leaseOf(1), 'ISS-2094 c3: the closed run left a lease, read malformed').toBeNull();
    const { classifyLease } = await import('../../src/issues/index.js');
    expect(classifyLease({ lease: await leaseOf(1), now: new Date(), fanout: 1 }).verdict).toBe(
      'none',
    );
    const [row] = (await db.execute(
      sql`SELECT session_context -> 'leaseLeft' AS left FROM issues WHERE id = ${ids[1]}`,
    )) as unknown as Array<{ left: Doc | null }>;
    expect(row?.left).toMatchObject({ releasedBy: 'run-close', minutes: 90 });
    expect(row?.left && 'holder' in row.left, 'the remnant still names a holder').toBe(false);
    expect(typeof row?.left?.released).toBe('string');
    expect((r.json as Doc).claimsReleased).toEqual(['ISS-1']);

    // The next run's claim is a write that takes the lease, and nothing holds the issue against it.
    const next = await openRun(1);
    const read = await say('GET', `/api/issues/${ids[1]}`);
    const taken = await say('PATCH', `/api/issues/${ids[1]}`, {
      sessionContext: {
        ...((read.json as Doc).sessionContext as Doc),
        lease: {
          holder: 'iss-1-0a1b2c3d',
          agent: 'claude',
          pid: '4242',
          renewedAt: new Date().toISOString(),
          minutes: 90,
        },
      },
    });
    expect(taken.status, JSON.stringify(taken.json)).toBe(200);
    expect((await leaseOf(1))?.holder).toBe('iss-1-0a1b2c3d');
    await close(next, { outcome: 'ended' });
  });

  it('leaves a claim another id holds, and one another box wrote', async () => {
    const otherBox = await createTestDevice((await createTestUser({ verified: true })).id);
    const session = await openRun(2);
    await claim(2, 'iss-2-11111111');
    await claim(3, 'iss-2-22222222', otherBox);
    const r = await close(session, {
      outcome: 'ended',
      claimHolders: ['iss-2-99999999', 'iss-2-22222222'],
    });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect((r.json as Doc).claimsReleased).toEqual([]);
    expect((await leaseOf(2))?.holder).toBe('iss-2-11111111');
    expect((await leaseOf(3))?.holder).toBe('iss-2-22222222');
  });

  it('gives nothing back on a close that is a death, nor on one naming no id', async () => {
    const died = await openRun(4);
    await claim(4, 'iss-4-33333333');
    expect((await close(died, { outcome: 'died', claimHolders: ['iss-4-33333333'] })).status).toBe(
      200,
    );
    expect((await leaseOf(4))?.holder).toBe('iss-4-33333333');
  });

  // ISS-2284 c127 (FB-1878): gwork's runs 939e1d6f and 2eeff7dc kept their leases after `run close`,
  // held under the run's own ids, which the box never named on the close
  it('gives back every lease held under the run own ids, its session and its box run id, on any issue', async () => {
    const boxRun = crypto.randomUUID();
    const session = await openRun(6, boxRun);
    await claim(6, session);
    await claim(7, boxRun);
    const r = await close(session, { outcome: 'ended' });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    expect((r.json as Doc).claimsReleased).toEqual(['ISS-6', 'ISS-7']);
    expect(await leaseOf(6)).toBeNull();
    expect(await leaseOf(7)).toBeNull();
  });

  it('ISS-2094 c4: a close carrying 600 touched files ends the run and keeps 500 on the record', async () => {
    const session = await openRun(5);
    const filesTouched = Array.from({ length: 600 }, (_, i) => `src/f${i}.ts`);
    const r = await close(session, {
      outcome: 'ended',
      checkpoint: { source: 'reconstructed_from_box', filesTouched },
    });
    expect(r.status, JSON.stringify(r.json)).toBe(200);
    const [row] = (await db.execute(
      sql`SELECT status FROM agent_sessions WHERE id = ${session}`,
    )) as unknown as Array<{ status: string }>;
    expect(row?.status).not.toBe('running');
    const [note] = (await db.execute(
      sql`SELECT body FROM comments WHERE issue_id = ${ids[5]} AND body LIKE '%run-evidence:%'`,
    )) as unknown as Array<{ body: string }>;
    expect(note?.body).toContain('Files touched (600; 500 kept, 100 left out):');
    expect(note?.body).toContain('`src/f499.ts`');
    expect(note?.body).not.toContain('`src/f500.ts`');
    await close(await openRun(5), { outcome: 'ended' });
  });
});
