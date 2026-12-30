// @direct-test-of packages/core/src/devices/run-report-unheld.ts
// @direct-test-of packages/core/src/issues/run-writes.ts
// @direct-test-of packages/core/src/runs/read.ts
// ISS-2351: gwork ISS-611's judge reported verdict ids the record never held; replayed via open and close.

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { api } from '../helpers/api.js';
import { closeWorld, type Doc, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  bindTestRunner,
  createTestDevice,
  createTestIssue,
  createTestUser,
} from '../helpers/factories.js';
import { projectBuiltFrom } from '../helpers/pattern-world.js';

let projectId = '';
let adminId = '';
let box = '';
let seq = 0;

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
  const { mintPat } = await import('../../src/credentials/pat.js');
  adminId = (await createTestUser({ verified: true })).id;
  projectId = await projectBuiltFrom(adminId, null);
  const deviceId = await createTestDevice(adminId);
  await addProjectMember(projectId, adminId, 'admin');
  await bindTestRunner(projectId, deviceId);
  box = (
    await mintPat({
      permissions: ['*'],
      userId: adminId,
      name: 'box-report-unheld',
      deviceId,
      projectIds: [projectId],
    })
  ).plaintext;
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

async function declared() {
  seq += 1;
  const issue = await createTestIssue(projectId, adminId, seq, {
    status: 'open',
    createdAt: new Date(Date.now() - 3_600_000),
  });
  const boxRunId = randomUUID();
  const res = await api(box, 'POST', '/api/devices/me/run-sessions', {
    projectId,
    runId: boxRunId,
    issueKeys: [issue.key],
    name: issue.key,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const sessionId = String((res.body as Doc).sessionId);
  const [criterion] = (await db.execute(sql`
    INSERT INTO issue_criteria (issue_id, n, statement, position)
    VALUES (${issue.id}, 1, 'the list opens on its overview', 0) RETURNING id
  `)) as unknown as Array<{ id: string }>;
  return { ...issue, boxRunId, sessionId, criterionId: String(criterion?.id) };
}

async function verdictBy(
  run: { id: string; criterionId: string },
  sessionId: string | null,
  evidence: string[] = [],
) {
  const [row] = (await db.execute(sql`
    INSERT INTO criterion_verdicts (criterion_id, issue_id, verdict, reason, author_agency, run_session_id, evidence)
    VALUES (${run.criterionId}, ${run.id}, 'fail', 'seen on the served build', 'agent', ${sessionId},
            ARRAY[${sql.join(
              evidence.map((e) => sql`${e}`),
              sql`, `,
            )}]::text[])
    RETURNING id
  `)) as unknown as Array<{ id: string }>;
  return String(row?.id);
}

async function attachment(issueId: string, name: string) {
  const [row] = (await db.execute(sql`
    INSERT INTO issue_attachments (issue_id, uploader_id, name, path, mime, size)
    VALUES (${issueId}, ${adminId}, ${name}, ${`test/${randomUUID()}`}, 'image/png', 1) RETURNING id
  `)) as unknown as Array<{ id: string }>;
  return String(row?.id);
}

const close = (sessionId: string, detail: string) =>
  api(box, 'POST', `/api/devices/me/run-sessions/${sessionId}/close`, { outcome: 'ended', detail });

const standing = (runId: string) =>
  api(box, 'GET', `/api/projects/${projectId}/runs/standing/${runId}`);

describe('a judging run reads its writes back, and its close flags verdict ids the record lacks (ISS-2351)', () => {
  it('the gwork shape: a report naming two verdicts and five files the record never held is closed and flagged', async () => {
    const run = await declared();
    const before = await standing(run.boxRunId);
    expect(before.status, JSON.stringify(before.body)).toBe(200);
    expect((before.body as Doc).writes, 'nothing written yet').toEqual({
      verdicts: [],
      attachments: [],
    });

    const report =
      'Judged ISS-611 c1 and c2 on the served build. Verdicts c380cd9b-0000-4000-8000-000000000001 and 04b6dbfc recorded. Evidence: c1-list.png, c1-empty.png, c2-form.png, c2-blank.png, c2-second.png; scratch dir removed.';
    const closed = await close(run.sessionId, report);
    expect(closed.status, 'the close is kept, never refused').toBe(200);
    expect((closed.body as Doc).reportUnheld).toEqual([
      'c380cd9b-0000-4000-8000-000000000001',
      '04b6dbfc',
    ]);

    const after = await standing(run.boxRunId);
    const flagged = (after.body as Doc).run as Doc;
    expect((flagged.reportUnheld as Doc).verdictIds).toEqual([
      'c380cd9b-0000-4000-8000-000000000001',
      '04b6dbfc',
    ]);
    expect(String((flagged.reportUnheld as Doc).line)).toContain('04b6dbfc');
    const listed = await api(box, 'GET', `/api/projects/${projectId}/runs/standing?scope=finished`);
    const row = ((listed.body as Doc).items as Doc[]).find((r) => r.boxRunId === run.boxRunId);
    expect(
      (row?.reportUnheld as Doc | undefined)?.verdictIds,
      'the master sees it in the list',
    ).toEqual(['c380cd9b-0000-4000-8000-000000000001', '04b6dbfc']);
  });

  it('a report naming only verdicts the record holds, whole or by prefix, flags nothing', async () => {
    const run = await declared();
    const held = await verdictBy(run, run.sessionId);
    const other = await declared();
    const elsewhere = await verdictBy(other, null);
    const closed = await close(
      run.sessionId,
      `verdict ${held} recorded; the master's verdict ${elsewhere.slice(0, 8)} stands. Landed at 8ab74c9f.`,
    );
    expect(closed.status).toBe(200);
    expect((closed.body as Doc).reportUnheld).toEqual([]);
    const after = await standing(run.boxRunId);
    expect(((after.body as Doc).run as Doc).reportUnheld).toBeNull();
  });

  it("writes: the run's own verdicts and the attachments they cite or it uploaded, never another run's", async () => {
    const run = await declared();
    const shot = await attachment(run.id, 'c1-list.png');
    const cited = await attachment(run.id, 'c1-empty.png');
    const mine = await verdictBy(run, run.sessionId, [`/api/attachments/${cited}/download`]);
    const other = await declared();
    await verdictBy(other, other.sessionId);
    await attachment(other.id, 'not-mine.png');

    const read = await standing(run.boxRunId);
    const writes = (read.body as Doc).writes as {
      verdicts: Doc[];
      attachments: Doc[];
    };
    expect(writes.verdicts.map((v) => v.id)).toEqual([mine]);
    expect(writes.verdicts[0]).toMatchObject({ issue: run.key, criterion: 1, verdict: 'fail' });
    expect(writes.attachments.map((a) => [a.id, a.cited]).sort()).toEqual(
      [
        [shot, false],
        [cited, true],
      ].sort(),
    );
    expect(writes.attachments.find((a) => a.id === cited)?.url).toBe(
      `/api/attachments/${cited}/download`,
    );
  });

  it('reads a file cited by its name as cited, only on the issue its verdict judges (ISS-2284 c96)', async () => {
    const run = await declared();
    const named = await attachment(run.id, 'c1-by-name.png');
    const left = await attachment(run.id, 'c1-left.png');
    await verdictBy(run, run.sessionId, ['c1-by-name.png']);
    const other = await declared();
    const sameName = await attachment(other.id, 'c1-by-name.png');

    const read = await standing(run.boxRunId);
    const writes = (read.body as Doc).writes as { attachments: Doc[] };
    expect(writes.attachments.map((a) => [a.id, a.cited]).sort()).toEqual(
      [
        [named, true],
        [left, false],
      ].sort(),
    );
    expect(writes.attachments.map((a) => a.id)).not.toContain(sameName);
  });
});
