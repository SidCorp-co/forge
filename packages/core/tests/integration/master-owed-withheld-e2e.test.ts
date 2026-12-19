/**
 * ISS-1888: a project whose open critical issues are all withheld read `admissible=0, owed=0` on
 * `GET masters/owed` with nothing said, so its master was retired idle. Each way the line can leave an
 * open issue out is seeded here on real Postgres, and the owed read must name that issue and its gate;
 * a project that admits nothing on the box names its refusal. Each case first asserts the silent
 * shape (the admissible list is empty) so the plant is proven to reproduce the observation.
 *
 * @direct-test-of packages/core/src/devices/withheld.ts
 * @direct-test-of packages/core/src/masters/owed-read.ts
 * @direct-test-of packages/core/src/masters/owed.ts
 */

import { randomUUID } from 'node:crypto';
import { masterFactsSchema } from '@forge/contracts/master-verdict';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { withKernelMarker } from '../../src/db/kernel-marker.js';
import { readAdmissibleIssues } from '../../src/devices/index.js';
import { readMasterOwedNow } from '../../src/masters/owed-read.js';
import { judgeMaster } from '../../src/masters/service.js';
import { DEFAULT_POLICY } from '../../src/project-config/default-policy.js';
import {
  closeWorld,
  ok,
  type Reply,
  requester,
  startQueue,
  testEnv,
} from '../helpers/ecosystem-world.js';
import {
  bindTestRunner,
  createTestDevice,
  createTestIssue,
  createTestProject,
  createTestUser,
} from '../helpers/factories.js';
import { seedProjectDocument } from '../helpers/release-world.js';

const hour = 3600;
/** A master's box facts: its pane alive and idle for an hour, nothing running. */
const idleFacts = () =>
  masterFactsSchema.parse({
    restarting: null,
    terminal: true,
    standing: 'proceed',
    pane: 'alive',
    capability: 'current',
    serversReadable: true,
    work: { poolWaits: false, jobPanes: 0 },
    conversation: { id: 'conv-1', transcript: 'present', elsewhere: 'none' },
    placement: null,
    holding: { kind: 'nothing' },
    turn: { kind: 'ended' },
    idle: {
      noWorkForSeconds: hour,
      pane: { doing: 'idle', lastEvent: 'Stop', lastEventAgoSeconds: hour },
      children: { total: 0, unfinished: [], lastClosedAgoSeconds: null },
    },
    limit: { refusal: null, hooks: 'unheard', turnStartedAgoMs: null },
    nudge: { last: null, since: 'unreported' },
  });

let ownerId = '';
let say: (method: string, path: string, body?: unknown) => Promise<Reply>;
const hourAgo = () => new Date(Date.now() - 3_600_000);

beforeAll(async () => {
  testEnv();
  const { app } = await import('../../src/index.js');
  const { signUserToken } = await import('../../src/credentials/jwt.js');
  await startQueue();
  ownerId = (await createTestUser({ verified: true })).id;
  const token = await signUserToken(ownerId);
  const ask = requester(app, { owner: token });
  say = (method, path, body) => ask('owner', method, path, body);
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

/** A project bound to its own box with two open critical issues (1 and 2), as sid-growth holds. */
async function world(policy?: Record<string, unknown>, priority = 'critical') {
  const project = await createTestProject(ownerId, policy ? { policy } : {});
  const deviceId = await createTestDevice(ownerId);
  const runnerId = await bindTestRunner(project.id, deviceId);
  const issues = [];
  for (const seq of [1, 2]) {
    issues.push(
      await createTestIssue(project.id, ownerId, seq, {
        status: 'open',
        createdAt: hourAgo(),
        priority,
      }),
    );
  }
  return { projectId: project.id, deviceId, runnerId, issues: issues as [Issue, Issue] };
}
type Issue = { id: string; key: string };

const listed = (deviceId: string, projectId: string) =>
  readAdmissibleIssues({ deviceId, projectId }).then((r) => r.items.map((i) => i.issueKey));
const reasons = (read: Awaited<ReturnType<typeof readMasterOwedNow>>) =>
  Object.fromEntries(read.withheld.map((w) => [w.issueKey, w.code]));

describe('the owed read names why an open issue is on no line (ISS-1888)', () => {
  it('control: both issues listed, nothing withheld, nothing refused', async () => {
    const w = await world();
    const read = await readMasterOwedNow(w.projectId);
    expect(read.work.admissible).toBe(2);
    expect(read.withheld).toEqual([]);
    expect(read.refused).toEqual([]);
  });

  it('a live blocker holds the dependent: it is named ISSUE_BLOCKED with the blocker', async () => {
    const w = await world();
    await db.execute(sql`
      INSERT INTO issue_dependencies (project_id, from_issue_id, to_issue_id, kind)
      VALUES (${w.projectId}, ${w.issues[0].id}, ${w.issues[1].id}, 'blocks')`);
    const read = await readMasterOwedNow(w.projectId);
    expect(read.work.admissible).toBe(1);
    expect(reasons(read)).toEqual({ 'ISS-2': 'ISSUE_BLOCKED' });
    expect(read.withheld[0]?.detail).toContain('ISS-1');
  });

  it('a live job over each issue withholds both: every one is named ISSUE_WORK_IN_FLIGHT, never an empty list', async () => {
    const w = await world();
    for (const issue of w.issues) {
      const runId = randomUUID();
      await withKernelMarker(db, async (tx) => {
        await tx.execute(sql`
          INSERT INTO pipeline_runs (id, project_id, issue_id, kind, status)
          VALUES (${runId}, ${w.projectId}, ${issue.id}, 'issue', 'running')`);
        await tx.execute(sql`
          INSERT INTO jobs (project_id, issue_id, pipeline_run_id, created_by, type, status, payload, queued_at)
          VALUES (${w.projectId}, ${issue.id}, ${runId}, ${ownerId}, 'code', 'running', '{}'::jsonb, now())`);
      });
    }
    expect(await listed(w.deviceId, w.projectId)).toEqual([]);
    const read = await readMasterOwedNow(w.projectId);
    expect(read.work.admissible).toBe(0);
    expect(reasons(read)).toEqual({
      'ISS-1': 'ISSUE_WORK_IN_FLIGHT',
      'ISS-2': 'ISSUE_WORK_IN_FLIGHT',
    });
  });

  it('manual intake withholds an open issue nobody released: ISSUE_ENTRY_NOT_RELEASED', async () => {
    const w = await world({ ...DEFAULT_POLICY, intake: { mode: 'manual' } });
    expect(await listed(w.deviceId, w.projectId)).toEqual([]);
    const read = await readMasterOwedNow(w.projectId);
    expect(reasons(read)).toEqual({
      'ISS-1': 'ISSUE_ENTRY_NOT_RELEASED',
      'ISS-2': 'ISSUE_ENTRY_NOT_RELEASED',
    });
  });

  it('a policy that declares no `open` state admits nothing: the refusal is in the read and on each issue', async () => {
    const states = { ...((DEFAULT_POLICY as { states?: Record<string, unknown> }).states ?? {}) };
    delete states.open;
    const w = await world({ ...DEFAULT_POLICY, states });
    expect(await listed(w.deviceId, w.projectId)).toEqual([]);
    const read = await readMasterOwedNow(w.projectId);
    expect(read.refused.map((r) => r.code)).toContain('POLICY_STATE_UNDECLARED');
    expect(reasons(read)).toEqual({
      'ISS-1': 'POLICY_STATE_UNDECLARED',
      'ISS-2': 'POLICY_STATE_UNDECLARED',
    });
  });

  /** A dated hold at the issues' events door, as the master records one, on both issues. */
  async function holdBoth(w: Awaited<ReturnType<typeof world>>, until: string) {
    await seedProjectDocument(w.projectId, ownerId, {
      environments: {
        dev: { tier: 'production', deploysFrom: 'main', deployment: { mode: 'external' } },
      },
    });
    for (const issue of w.issues) {
      ok(
        await say('POST', `/api/issues/${issue.id}/events`, {
          kind: 'decision',
          contract: 1,
          fields: [
            { key: 'decision', value: 'Sequence after ISS-124.' },
            { key: 'why', value: 'A deploy freeze runs until then.' },
            { key: 'until', value: until },
          ],
        }),
        201,
      );
    }
  }
  const nextWeek = () => new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);

  it('ISS-1893: a dated hold on a HIGH issue keeps it on the line, with the hold as data, never withheld', async () => {
    const w = await world(undefined, 'high');
    const until = nextWeek();
    await holdBoth(w, until);
    const read = await readMasterOwedNow(w.projectId);
    // planted red: with the hold taking the row off the line this read 0 admissible and ISSUE_HELD_BY_DECISION
    expect(read.work.admissible).toBe(2);
    expect(read.withheld).toEqual([]);
    expect(read.work.owedLine).toContain('2 open issues are held by your own decision');
    expect(read.work.owedLine).toContain('Sequence after ISS-124.');
    expect(read.work.owedLine).toContain('A deploy freeze runs until then.');
    expect(read.work.owedLine).toContain(`until ${until}`);
    expect(read.work.owedLine).toMatch(/by user:/);
    expect(read.work.owedLine).not.toContain('open for you to build');
  });

  it('ISS-1893: a master with only held issues is not idle and is not retired as idle', async () => {
    const w = await world(undefined, 'medium');
    await holdBoth(w, nextWeek());
    const { verdict } = await judgeMaster({
      deviceId: w.deviceId,
      runnerId: w.runnerId,
      projectId: w.projectId,
      facts: idleFacts(),
    });
    // planted red: with the hold taking both rows off the line the verdict was retire, nothing_owed
    expect(verdict.act).not.toBe('retire');
  });

  it('ISS-1893: a lapsed hold reads as a plain admissible row, no hold on it', async () => {
    const w = await world(undefined, 'medium');
    await holdBoth(w, nextWeek());
    // the decisions' dates pass: the hold ends by itself
    await db.execute(sql`
      UPDATE activity_log
         SET payload = jsonb_set(payload, '{fields}', (
           SELECT jsonb_agg(CASE WHEN f->>'key' = 'until'
                                 THEN jsonb_build_object('key', 'until', 'value', '2020-01-01')
                                 ELSE f END)
             FROM jsonb_array_elements(payload->'fields') f))
       WHERE issue_id IN (${w.issues[0].id}, ${w.issues[1].id}) AND action LIKE '%decision%'`);
    const read = await readMasterOwedNow(w.projectId);
    expect(read.work.admissible).toBe(2);
    expect(read.work.owedLine).toContain('2 admissible issues are open for you to build');
    expect(read.work.owedLine).not.toContain('held by your own decision');
  });

  it('a dated hold on a CRITICAL issue is the same: listed with its hold', async () => {
    const w = await world();
    await holdBoth(w, nextWeek());
    const read = await readMasterOwedNow(w.projectId);
    expect(read.work.admissible).toBe(2);
    expect(read.withheld).toEqual([]);
    expect(read.work.owedLine).toContain('held by your own decision');
    expect(read.work.owedLine).toContain('Sequence after ISS-124.');
  });

  /** A project of `n` open medium issues, oldest first, the first `held` of them decision-held on a date. */
  async function crowded(n: number, held: number) {
    const w = await world();
    await db.execute(sql`DELETE FROM issues WHERE project_id = ${w.projectId}`);
    await seedProjectDocument(w.projectId, ownerId, {
      environments: {
        dev: { tier: 'production', deploysFrom: 'main', deployment: { mode: 'external' } },
      },
    });
    const issues: Issue[] = [];
    for (let seq = 1; seq <= n; seq++) {
      issues.push(
        await createTestIssue(w.projectId, ownerId, seq, {
          status: 'open',
          createdAt: new Date(Date.now() - (n - seq + 1) * 60_000),
          priority: 'medium',
        }),
      );
    }
    for (const issue of issues.slice(0, held)) {
      ok(
        await say('POST', `/api/issues/${issue.id}/events`, {
          kind: 'decision',
          contract: 1,
          fields: [
            { key: 'decision', value: 'Sequence after ISS-124.' },
            { key: 'why', value: 'A deploy freeze runs until then.' },
            { key: 'until', value: nextWeek() },
          ],
        }),
        201,
      );
    }
    return w;
  }

  it('ISS-1890 (ISS-1893): 25 open issues, the first 20 held: the 5 unheld lead the line and every held one stays listed', async () => {
    const w = await crowded(25, 20);
    const read = await readMasterOwedNow(w.projectId);
    expect(read.work.admissible).toBe(25);
    expect(read.work.owedLine).toContain('ISS-21');
    expect(read.work.owedLine).toContain('ISS-25');
    expect(read.work.owedLine).toContain('20 open issues are held by your own decision');
    expect(read.withheld.filter((x) => x.code === 'ISSUE_NOT_LISTED')).toEqual([]);
  });

  it('ISS-1893: a held issue is listed whatever the limit; only a row truly past it is unlisted', async () => {
    const w = await crowded(25, 3);
    const read = await readMasterOwedNow(w.projectId);
    expect(read.work.admissible).toBe(23);
    expect(read.withheld.map((x) => x.issueKey)).toEqual(['ISS-24', 'ISS-25']);
    expect(read.withheld.every((x) => x.code === 'ISSUE_NOT_LISTED')).toBe(true);
  });

  it('ISS-1893: 60 held issues and 3 unheld: all 63 stay on the line, none withheld', async () => {
    const w = await crowded(63, 60);
    const read = await readMasterOwedNow(w.projectId);
    expect(read.work.admissible).toBe(63);
    expect(read.withheld).toEqual([]);
    expect(read.work.owedLine).toContain('60 open issues are held by your own decision');
  }, 120_000);

  it('a project whose runner row is on another box reads no issue there: PROJECT_NOT_BOUND_TO_DEVICE, not silence', async () => {
    const w = await world();
    const other = await createTestDevice(ownerId);
    expect(await listed(other, w.projectId)).toEqual([]);
    const { readWithheldIssues } = await import('../../src/devices/index.js');
    const read = await readWithheldIssues({
      deviceId: other,
      projectId: w.projectId,
      listed: new Set(),
    });
    expect(read.refused.map((r) => r.code)).toEqual(['PROJECT_NOT_BOUND_TO_DEVICE']);
  });
});
