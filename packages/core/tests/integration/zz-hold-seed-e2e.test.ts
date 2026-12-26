// scratch, never committed: seeds forge-dev's shape and holds the database open for psql
import { existsSync, writeFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { closeWorld, testEnv } from '../helpers/ecosystem-world.js';
import { addProjectMember, bindTestRunner, createTestDevice, createTestUser, seedOrg } from '../helpers/factories.js';
import { type Scale, seedAtScale } from '../helpers/scale-world.js';

const OUT = '/home/dev/forge/projects/forge-core-dev/.claude/worktrees/b-perf27/.claude/scratch/hold.json';
const SENTINEL = '/home/dev/forge/projects/forge-core-dev/.claude/worktrees/b-perf27/.claude/scratch/hold.on';
const SCALE: Scale = { requirements: 88, criteriaPerRequirement: 8, issues: 1100, criteriaPerIssue: 5, verdictsPerCriterion: 4, releases: 1200, feedback: 500, activityPerIssue: 20, live: true, states: true };
const SHARE: Scale = { requirements: 22, criteriaPerRequirement: 6, issues: 280, criteriaPerIssue: 4, verdictsPerCriterion: 3, releases: 135, feedback: 125, activityPerIssue: 8, open: 20, live: true, states: true };
function shareOf(n: number): Scale {
  switch (n % 4) {
    case 1: return { ...SHARE, releases: 0, live: false };
    case 2: return { ...SHARE, feedback: 0, open: 0 };
    case 3: return { ...SHARE, requirements: 6, issues: 60, releases: 10, feedback: 20, open: 30 };
    default: return { ...SHARE, batches: 40 };
  }
}
process.env.ADMIN_EMAILS = 'ops@test.forge.local';
beforeAll(async () => { testEnv(); }, 60_000);
afterAll(closeWorld);
it('holds', async () => {
  const { app } = await import('../../src/index.js');
  const { serve } = await import('@hono/node-server');
  serve({ fetch: app.fetch, port: 47911, hostname: '127.0.0.1' });
  const { signUserToken } = await import('../../src/credentials/jwt.js');
  const ownerId = (await createTestUser({ verified: true })).id;
  const p = await seedAtScale(ownerId, SCALE);
  const acrossId = (await createTestUser({ verified: true, email: 'ops@test.forge.local' })).id;
  await addProjectMember(p, acrossId, 'admin');
  const orgId = await seedOrg(acrossId);
  for (let n = 1; n < Number(process.env.HOLD_PROJECTS ?? 27); n++) await seedAtScale(acrossId, shareOf(n), { orgId });
  const deviceId = await createTestDevice(ownerId);
  await bindTestRunner(p, deviceId);
  await db.execute(sql`ALTER TABLE kernel_transitions DISABLE TRIGGER USER`);
  await db.execute(sql`UPDATE kernel_transitions SET machine_version = 999 WHERE entity = 'issue' AND to_status = 'closed'`);
  await db.execute(sql`ALTER TABLE kernel_transitions ENABLE TRIGGER USER`);
  await db.execute(sql`SET session_replication_role = replica`);
  await db.execute(sql`INSERT INTO repo_pull_requests (project_id, binding_id, number, repo_full_name, title, state, head_ref, head_sha, base_ref, base_sha, merged_at, merge_commit_sha)
    SELECT ${p}, '00000000-0000-4000-8000-0000000000aa', g, 'o/r', 'pr '||g, CASE WHEN g % 40 = 0 THEN 'open' ELSE 'merged' END,
      CASE WHEN g <= 300 THEN 'dev' ELSE 'feat/'||g END, md5(g::text)||'abcdef01', CASE WHEN g <= 300 THEN 'main' ELSE 'dev' END, md5('b'||g)||'abcdef01',
      CASE WHEN g % 40 = 0 THEN NULL ELSE now() - make_interval(hours => g) END, CASE WHEN g % 40 = 0 THEN NULL ELSE md5('m'||g)||'abcdef01' END
    FROM generate_series(1, 1500) g`);
  await db.execute(sql`SET session_replication_role = origin`);
  await db.execute(sql`ANALYZE`);
  writeFileSync(OUT, JSON.stringify({ url: process.env.DATABASE_URL, project: p, ownerToken: await signUserToken(ownerId), acrossToken: await signUserToken(acrossId) }));
  writeFileSync(SENTINEL, 'on');
  while (existsSync(SENTINEL)) await new Promise((r) => setTimeout(r, 5000));
}, 10_000_000);
