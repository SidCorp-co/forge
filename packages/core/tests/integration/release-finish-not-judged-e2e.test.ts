// ISS-2093 c33 on sid-growth 0.173.7's shape: a finish names each closed issue's unjudged criteria.
// @direct-test-of packages/core/src/release-batch/finish-job.ts
// @direct-test-of packages/core/src/release-batch/finish-record.ts
// @direct-test-of packages/core/src/release-batch/record-not-judged.ts

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { acceptReleaseBatchFinish } from '../../src/release-batch/finish-job.js';
import { readReleaseRunState } from '../../src/release-batch/state.js';
import { landedIssue, statusOf, world } from '../helpers/landed-world.js';
import { LANDING, SHIPPED } from '../helpers/shipped-commit-host.js';
import {
  finishedRecord,
  hold,
  passedAt,
  shippedCommitOf,
  useShippedCommitWorld,
} from '../helpers/shipped-commit-world.js';

useShippedCommitWorld();

async function claimedTogether(issueIds: string[]): Promise<string> {
  const runId = randomUUID();
  const metadata = {
    source: 'release-batch',
    issueIds,
    __forge_deploy_confirm: hold('succeeded', SHIPPED),
  };
  await db.execute(sql`
    INSERT INTO pipeline_runs (id, project_id, kind, status, metadata, release_version)
    VALUES (${runId}, ${world.projectId}, 'system', 'running', ${JSON.stringify(metadata)}::jsonb,
            '0.173.7')
  `);
  for (const id of issueIds) {
    await db.execute(sql`UPDATE issues SET release_batch_run_id = ${runId} WHERE id = ${id}`);
  }
  return runId;
}

async function finishOf(runId: string) {
  await acceptReleaseBatchFinish(runId, { type: 'user', id: world.ownerId, agency: 'agent' });
  const finish = await finishedRecord(runId);
  const until = Date.now() + 10_000;
  while ((await shippedCommitOf(runId)) === null && Date.now() < until) {
    await new Promise((r) => setTimeout(r, 200));
  }
  return finish;
}

describe('a release finish names the criteria no judge passed (ISS-2093 c33)', () => {
  it('names the unjudged issue by key and number, closes both, and the state answers it', async () => {
    const judged = await landedIssue(21, LANDING, ['The digest lists the week']);
    await passedAt(judged, SHIPPED);
    const unjudged = await landedIssue(22, LANDING);
    const runId = await claimedTogether([judged, unjudged]);

    const finish = await finishOf(runId);

    expect(finish, JSON.stringify(finish)).toMatchObject({ state: 'finished' });
    expect(finish.notJudged).toEqual([{ id: unjudged, key: 'ISS-22', criteria: [1, 2, 3] }]);
    expect(await statusOf(unjudged)).toBe('closed');
    expect(await statusOf(judged)).toBe('closed');
    const state = await readReleaseRunState(runId);
    expect(state?.finish?.notJudged).toEqual([
      { id: unjudged, key: 'ISS-22', criteria: [1, 2, 3] },
    ]);
  });

  it('adds no such line where every closed issue passed', async () => {
    const judged = await landedIssue(23, LANDING, ['The digest lists the week']);
    await passedAt(judged, SHIPPED);
    const runId = await claimedTogether([judged]);

    const finish = await finishOf(runId);

    expect(finish, JSON.stringify(finish)).toMatchObject({ state: 'finished', closed: [judged] });
    expect(finish).not.toHaveProperty('notJudged');
    expect((await readReleaseRunState(runId))?.finish).not.toHaveProperty('notJudged');
  });
});
