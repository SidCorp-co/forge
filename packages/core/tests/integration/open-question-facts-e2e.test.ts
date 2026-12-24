// ISS-2228: core posts no open question to a room from a timer; the project's master READS each open
// question with its facts (age, duplicate, what was said in its thread, who owes it) and writes to the
// room itself. The 2026-12-24 18:00Z flood is planted: the same CF-token question twice, an
// urgentOnly one the thread already spoke to, an issue criterion posted as a question, and a fresh
// owner decision that is none of those.
// @direct-test-of packages/core/src/questions/open-facts.ts
// @direct-test-of packages/core/src/questions/read.ts

import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { coreTimers } from '../../src/timer-registry.js';
import { createTestIssue, createTestProject, createTestUser, rows } from '../helpers/factories.js';

let projectId = '';
let issueId = '';
const ids: Record<string, string> = {};

async function plant(
  key: string,
  prompt: string,
  o: {
    hoursAgo: number;
    blocker?: 'human' | 'master_or_peer';
    askedOf?: string | null;
    onIssue?: boolean;
    tmid?: string;
  },
) {
  const id = randomUUID();
  ids[key] = id;
  const step = JSON.stringify([
    {
      round: 1,
      prompt,
      askedAt: new Date(Date.now() - o.hoursAgo * 3_600_000).toISOString(),
      answerShape: 'free_text',
      needed: 'a decision',
    },
  ]);
  await rows(sql`INSERT INTO agent_questions
    (id, project_id, issue_id, status, blocker_kind, asked_of_user_id, decider_thread_rid, decider_thread_tmid, steps, created_at)
    VALUES (${id}, ${projectId}, ${o.onIssue ? issueId : null}, 'open', ${o.blocker ?? 'human'},
            ${o.askedOf ?? null}, ${o.tmid ? 'rid-1' : null}, ${o.tmid ?? null}, ${step}::jsonb,
            now() - make_interval(hours => ${o.hoursAgo}))
    RETURNING id`);
}

beforeAll(async () => {
  const owner = await createTestUser();
  projectId = (await createTestProject(owner.id)).id;
  issueId = (
    await createTestIssue(projectId, owner.id, 1, { status: 'open', createdAt: new Date() })
  ).id;
  await plant('cfA', 'CF purge token: owner creates 2026-12-24', {
    hoursAgo: 30,
    blocker: 'human',
    askedOf: owner.id,
  });
  await plant('cfB', 'CF  purge token: owner creates 2026-12-24 ', {
    hoursAgo: 29,
    blocker: 'human',
    askedOf: owner.id,
  });
  await plant('urgent', 'Keep urgentOnly on the release check?', {
    hoursAgo: 6,
    blocker: 'human',
    askedOf: owner.id,
    tmid: 'tmid-1',
  });
  await plant('criterion', 'Criterion 3: the export lists drafts', {
    hoursAgo: 5,
    blocker: 'master_or_peer',
    onIssue: true,
  });
  await plant('fresh', 'May the 0.54.0 release go to production?', {
    hoursAgo: 1,
    blocker: 'human',
    askedOf: owner.id,
  });
});

describe('the master reads the open questions as facts; core posts none', () => {
  it('no timer posts a question to a room', () => {
    expect(coreTimers().map((t) => t.name)).not.toContain('venue-redelivery');
  });

  it('the duplicate pair names the older one; the criterion is no owner decision; a fresh one stands alone', async () => {
    const { questionFactsOf } = await import('../../src/questions/open-facts.js');
    const facts = await questionFactsOf(projectId, Object.values(ids));
    expect(facts.get(ids.cfA as string)).toMatchObject({
      duplicateOf: null,
      ageHours: 30,
      owedBy: 'person',
    });
    expect(facts.get(ids.cfB as string)).toMatchObject({ duplicateOf: ids.cfA });
    expect(facts.get(ids.criterion as string)).toMatchObject({
      owedBy: 'master_or_peer',
      namedDecider: false,
      onIssue: true,
    });
    expect(facts.get(ids.fresh as string)).toMatchObject({
      duplicateOf: null,
      ageHours: 1,
      namedDecider: true,
      heardSince: null,
    });
    expect(facts.get(ids.urgent as string)).toMatchObject({ heardSince: 0 });
  });
});
