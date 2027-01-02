import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { settleSessionFires } from '../../src/schedules/fires.js';
import { api, userToken } from '../helpers/api.js';
import {
  addProjectMember,
  bindTestRunner,
  createTestDevice,
  createTestProject,
  createTestUser,
} from '../helpers/factories.js';
import { boxToken, type Served, serveCore, stopCore } from '../helpers/preview-world.js';
import { SessionBox, SUPPORT_BOX_CAPS } from '../helpers/support-session-box.js';

/**
 * ISS-2284 c6-c8 (from ISS-1874): a scheduled run records the fires and issues it read before it
 * proposed, and a refused deploy or repository read with what placed it; the fire answers what was
 * recorded and the standing lists each refusal placed by neither a verification nor a case.
 *
 * @direct-test-of packages/core/src/automation/unplaced-failures.ts
 * @direct-test-of packages/core/src/automation/read.ts
 * @direct-test-of packages/core/src/schedules/run-record.ts
 */

type Row = Record<string, unknown>;

let core: Served;
let box: SessionBox;
let projectId = '';
let owner = '';

const WAKE = `return { wake: true, why: 'a deploy was refused' };`;
const record = (taken: boolean) => ({
  delta: 'Nothing new since the last run.',
  conclusion: 'The deploy was refused.',
  action: taken
    ? { taken: true, said: 'Filed the refusal once.', evidence: 'ISS-9001' }
    : { taken: false, said: 'Nothing to change; a second refusal would make it due.' },
  next: { what: 'Read the deploy again', who: 'this schedule', when: 'next run' },
});

beforeAll(async () => {
  const o = await createTestUser({ verified: true });
  projectId = (await createTestProject(o.id)).id;
  await addProjectMember(projectId, o.id, 'owner');
  owner = await userToken(o.id);
  core = await serveCore();
  const deviceId = await createTestDevice(o.id);
  await bindTestRunner(projectId, deviceId);
  await db.execute(sql`UPDATE runners SET last_seen_at = now() WHERE device_id = ${deviceId}`);
  await db.execute(
    sql`UPDATE devices SET capabilities = ${SUPPORT_BOX_CAPS}::jsonb WHERE id = ${deviceId}`,
  );
  box = new SessionBox(core.base, await boxToken(o.id, deviceId), deviceId);
  box.finishTurns = false;
  await box.connect();
}, 120_000);

afterAll(async () => {
  box?.control?.close();
  if (core) await stopCore(core);
});

const create = async (name: string) => {
  const res = await api(owner, 'POST', '/api/schedules', {
    projectId,
    name,
    cron: '0 * * * *',
    kind: 'prompt',
    prompt: 'Check the deploy and act on what you find.',
    enabled: false,
    script: WAKE,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return String(res.body.id);
};

const run = async (scheduleId: string) => {
  const res = await api(owner, 'POST', `/api/schedules/${scheduleId}/run`);
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return String(res.body.fireId);
};

const automation = async (path: string) => {
  const res = await api(owner, 'GET', `/api/projects/${projectId}/automation/${path}`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body as { fire: Row; fires: Row[] };
};

const runAndEnd = async (scheduleId: string, body: object) => {
  const fireId = await run(scheduleId);
  const [f] = [
    ...(await db.execute(sql`SELECT session_id FROM schedule_runs WHERE id = ${fireId}`)),
  ] as Row[];
  expect(f?.session_id, `fire ${fireId} woke no session`).toBeTruthy();
  const posted = await api(owner, 'POST', `/api/schedules/runs/${fireId}/record`, body);
  expect(posted.status, JSON.stringify(posted.body)).toBe(201);
  await settleSessionFires(db, {
    sessionIds: [String(f?.session_id)],
    sessionStatus: 'completed',
    actor: { type: 'system' },
    source: 'test',
  });
  return fireId;
};

describe('a run records what it read first and the refusal it met, and the unplaced ones are listed (ISS-2284 c6-c8)', () => {
  it('keeps readFirst and failure on the fire, lists a failure with neither verification nor case, and refuses nothing for their absence', async () => {
    const id = await create('watch with history');
    const earlier = await runAndEnd(id, record(false));
    const read = {
      ...record(true),
      readFirst: { fires: [earlier], issues: ['ISS-9001'] },
      failure: { kind: 'deploy' },
    };
    const unplaced = await runAndEnd(id, read);
    const verified = await runAndEnd(id, {
      ...record(false),
      failure: { kind: 'repository_read', verification: 'GET /repos/x answered 200 on retry' },
    });
    const cased = await runAndEnd(id, {
      ...record(false),
      failure: { kind: 'deploy', case: 'CASE-12 to the Coolify seat' },
    });
    const bare = await runAndEnd(id, record(false));

    const detail = await automation(`fires/${unplaced}`);
    expect(detail.fire.record).toMatchObject({
      readFirst: { fires: [earlier], issues: ['ISS-9001'] },
      failure: { kind: 'deploy' },
    });
    expect((await automation(`fires/${bare}`)).fire.record).not.toHaveProperty('readFirst');

    const standing = (await automation('standing')) as unknown as {
      unplacedFailures: Array<{ fireId: string; kind: string; scheduleName: string }>;
    };
    const listed = standing.unplacedFailures.map((f) => f.fireId);
    expect(listed).toContain(unplaced);
    for (const placed of [verified, cased, bare, earlier]) expect(listed).not.toContain(placed);
    expect(standing.unplacedFailures.find((f) => f.fireId === unplaced)).toMatchObject({
      kind: 'deploy',
      scheduleName: 'watch with history',
    });

    const fireId = await run(id);
    const wrong = await api(owner, 'POST', `/api/schedules/runs/${fireId}/record`, {
      ...record(false),
      failure: { kind: 'dns' },
    });
    expect(wrong.status, JSON.stringify(wrong.body)).toBeGreaterThanOrEqual(400);
  });
});
