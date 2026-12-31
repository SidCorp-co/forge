/**
 * ISS-2392 (FB-1847): a project's rule may give the release record, which closes the issue, to somebody
 * other than its master. A standing decision naming them (`record-by`) holds the landed issue on them,
 * recorded before the landing or after it; the pass's line says so and teaches the call. Against real
 * Postgres, through the reconciler's own pass and the composed owed read.
 *
 * @direct-test-of packages/core/src/pipeline/wedge-landed.ts
 * @direct-test-of packages/core/src/masters/owed-wedge.ts
 * @direct-test-of packages/core/src/issues/record-events/write.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { writeScreenedRecordEvent } from '../../src/issues/record-events/write.js';
import { owedLine } from '../../src/masters/owed.js';
import { composeOwed } from '../../src/masters/owed-compose.js';
import { runReconcilerOnce } from '../../src/pipeline/reconciler.js';
import { landedWorkOwed } from '../../src/pipeline/wedge-landed.js';
import { closeWorld, startQueue, testEnv } from '../helpers/ecosystem-world.js';
import {
  bindTestRunner,
  createTestDevice,
  createTestIssue,
  createTestProject,
  createTestUser,
  truncateAll,
} from '../helpers/factories.js';

const COMMIT = `${'a'.repeat(39)}1`;

let projectId: string;
let ownerId: string;
let seq = 0;

beforeAll(async () => {
  testEnv();
  await import('../../src/index.js');
  await startQueue();
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

beforeEach(async () => {
  await truncateAll();
  ownerId = (await createTestUser()).id;
  projectId = (await createTestProject(ownerId)).id;
});

const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);

/** A landed `in_progress` issue nothing has written to for half an hour. */
async function wedged(mark: { landed: boolean }): Promise<string> {
  seq += 1;
  const issue = await createTestIssue(projectId, ownerId, seq, {
    status: 'in_progress',
    createdAt: minutesAgo(60),
    ...(mark.landed ? { mergedAt: minutesAgo(20) } : {}),
  });
  await db.execute(sql`
    UPDATE issues SET merged_commit_sha = ${mark.landed ? COMMIT : null},
                      updated_at = now() - interval '30 minutes'
     WHERE id = ${issue.id}`);
  return issue.id;
}

// ISS-2392 (FB-1847): a project's rule may give the release record to somebody other than its master
describe('landed work whose release record a decision gives to another is held on them', () => {
  const RECORD_BY = [
    { key: 'decision', value: 'Lucy writes the release record' },
    { key: 'why', value: 'the delivery rule gives the close to QA' },
    { key: 'record-by', value: 'Lucy' },
  ];
  const write = (issueId: string, fields: { key: string; value: string }[]) =>
    writeScreenedRecordEvent({
      projectId,
      issueId,
      kind: 'decision',
      contract: 1,
      fields,
      actor: { type: 'user', id: ownerId, agency: 'human' },
    });
  /** The record as it stands in the log, dated; written past the door so its age can be planted. */
  const decided = (issueId: string, fields: typeof RECORD_BY, at: Date) =>
    db.execute(sql`
      INSERT INTO activity_log (issue_id, actor_type, actor_id, actor_agency, action, payload, created_at)
      VALUES (${issueId}, 'user', ${ownerId}, 'human', 'record.decision',
              ${JSON.stringify({ contract: 1, fields })}::jsonb, ${at.toISOString()}::timestamptz)`);
  const passLine = async () => {
    const deviceId = await createTestDevice(ownerId);
    await bindTestRunner(projectId, deviceId);
    return owedLine((await composeOwed(deviceId, projectId)).owedNow);
  };
  const asked = (line: string) =>
    line.match(/work landed and nothing holding [^(]*\(([^)]*)\)/)?.[1];

  it.each([
    ['before', 25],
    ['after', 5],
  ])('a record-by recorded %s the landing asks nothing and names who', async (_when, ago) => {
    const id = await wedged({ landed: true });
    await runReconcilerOnce();
    await decided(id, RECORD_BY, minutesAgo(ago));

    const line = await passLine();
    expect(asked(line), line).toBeUndefined();
    expect(line).toMatch(new RegExp(`ISS-${seq} ${id} held on Lucy`));
    expect(line, 'no standing act asks the release either').not.toContain(`ISS-${seq}: `);
  });

  it('still names one no such decision covers, and teaches how to give the record away', async () => {
    const id = await wedged({ landed: true });
    await runReconcilerOnce();
    const other = [
      { key: 'decision', value: 'keep the landed branch' },
      { key: 'why', value: 'a follow-up reads it' },
    ];
    await decided(id, other, minutesAgo(25));

    const line = await passLine();
    expect(asked(line)).toContain(id);
    expect(line).not.toContain('held on');
    expect(line).toContain('gives the release record or the close to somebody else');
    expect(line).toContain('api issues/<id>/events -X POST');
    expect(line).toContain('{"key":"record-by","value":"<who>"}');
  });

  it('asks again once the record-by lapses', async () => {
    const id = await wedged({ landed: true });
    await runReconcilerOnce();
    const until = { key: 'until', value: minutesAgo(1).toISOString() };
    await decided(id, [...RECORD_BY, until], minutesAgo(25));

    expect((await landedWorkOwed(projectId))[0]?.recordBy).toBeUndefined();
  });

  it('takes at the events door the record the line teaches', async () => {
    const id = await wedged({ landed: true });
    await write(id, RECORD_BY);

    expect((await landedWorkOwed(projectId))[0]).toMatchObject({ issueId: id, recordBy: 'Lucy' });
  });

  it.each([
    ['names the master', [RECORD_BY[1], { key: 'record-by', value: 'the project master' }]],
    ['carries no why', [RECORD_BY[0], RECORD_BY[2]]],
  ])('refuses by name a record-by that %s', async (_case, fields) => {
    const id = await wedged({ landed: false });
    await expect(write(id, fields as typeof RECORD_BY)).rejects.toMatchObject({
      refusals: [expect.objectContaining({ code: 'EVENT_RECORD_BY_INVALID' })],
    });
  });
});
