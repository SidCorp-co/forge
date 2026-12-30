/**
 * @direct-test-of packages/core/src/boxes/service.ts
 * @direct-test-of packages/core/src/boxes/rules.ts
 * @direct-test-of packages/core/src/boxes/allocate.ts
 * @direct-test-of packages/core/src/boxes/read.ts
 */

import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { db } from '../../src/db/client.js';
import { closeWorld, type Doc } from '../helpers/ecosystem-world.js';
import { type BoxWorld, boxFrames, boxWorld, healthy } from '../helpers/forge-box-world.js';

let w: BoxWorld;

beforeAll(async () => {
  w = await boxWorld();
}, 120_000);

afterAll(async () => {
  await closeWorld();
});

describe('an ios box on a device that serves it (ISS-2378)', () => {
  const macHealth = () =>
    healthy({
      modes: [
        ...healthy().modes,
        {
          mode: 'ios',
          serves: true,
          lacks: [],
          fix: null,
          cost: { memoryMb: 2500, diskMb: 1024, cpuCores: 2 },
          versions: { 'agent-device': '0.21.38' },
        },
      ],
    });
  const app = 'https://expo.dev/artifacts/eas/sidpeak-1.2.0-preview.tar.gz';

  it('refuses an app on a mode that installs none, and opens no box', async () => {
    await w.beat(macHealth());
    const before = await db.execute(
      sql`SELECT count(*)::int AS n FROM boxes WHERE project_id = ${w.projectId}`,
    );
    const r = await w.say('agent', 'POST', `/api/projects/${w.projectId}/boxes`, {
      mode: 'browser',
      issueId: w.issueId,
      app,
    });
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ code: 'BOX_APP_INVALID' });
    const after = await db.execute(
      sql`SELECT count(*)::int AS n FROM boxes WHERE project_id = ${w.projectId}`,
    );
    expect(after).toEqual(before);
  });

  it('opens on the Mac with the build, and stands at agent once the device says the app is up', async () => {
    await w.beat(macHealth());
    const opened = await w.say('agent', 'POST', `/api/projects/${w.projectId}/boxes`, {
      mode: 'ios',
      issueId: w.issueId,
      criterion: 2,
      runId: 'run-ios',
      app,
    });
    expect(opened.status, JSON.stringify(opened.json)).toBe(201);
    const id = (opened.json.box as Doc).id as string;
    expect(opened.json.box).toMatchObject({ mode: 'ios', state: 'opening', app });
    const [open] = await boxFrames(id, 'box.open');
    expect(open?.data).toMatchObject({ boxId: id, mode: 'ios', warm: false, app });
    const ready = await w.say('device', 'POST', `/api/boxes/${id}/report`, {
      kind: 'state',
      state: 'ready',
      offer: { codec: 'jpeg-frames', width: 393, height: 852 },
    });
    expect(ready.status, JSON.stringify(ready.json)).toBe(200);
    expect(ready.json.box).toMatchObject({
      state: 'agent',
      app,
      view: { codec: 'jpeg-frames', width: 393, height: 852 },
    });
    const shooting = w.say('agent', 'POST', `/api/boxes/${id}/acts`, {
      command: ['screenshot'],
      runId: 'run-ios',
    });
    await expect
      .poll(async () => (await boxFrames(id, 'box.act')).length, { timeout: 10_000 })
      .toBe(1);
    const sent = (await boxFrames(id, 'box.act'))[0]?.data as Doc;
    expect(sent).toMatchObject({ command: ['screenshot'], kind: 'read' });
    const shot = 'Screenshot saved to /Users/qa/forge/boxes/b/shots/0001.png';
    await w.say('device', 'POST', `/api/boxes/${id}/report`, {
      kind: 'act',
      actId: sent.actId,
      exitCode: 0,
      stdout: shot,
      stderr: '',
      durationMs: 812,
    });
    expect((await shooting).json).toMatchObject({ act: { state: 'done', stdout: shot } });
    const closed = await w.say('agent', 'POST', `/api/boxes/${id}/close`, {});
    expect(closed.status).toBe(200);
  });
});
