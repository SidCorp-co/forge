/**
 * @direct-test-of packages/core/src/boxes/service.ts
 * @direct-test-of packages/core/src/boxes/rules.ts
 * @direct-test-of packages/core/src/boxes/allocate.ts
 * @direct-test-of packages/core/src/boxes/read.ts
 * @direct-test-of packages/core/src/boxes/act-shot.ts
 * @direct-test-of packages/core/src/boxes/routes.ts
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

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452000004d800000a0c', 'hex');
const sendShot = async (id: string, actId: string, bytes: Buffer = PNG) => {
  const form = new FormData();
  form.set('shot', new File([new Uint8Array(bytes)], 'shot.png', { type: 'image/png' }));
  const r = await w.app.request(`/api/boxes/${id}/acts/${actId}/shot`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${w.deviceToken}`, 'X-Forge-Lifecycle': '10' },
    body: form,
  });
  return { status: r.status, json: (await r.json()) as Doc };
};
/** An agent's act, the frame the device was sent for it, and a way to report it done. */
const actOn = async (id: string, command: string[]) => {
  const n = (await boxFrames(id, 'box.act')).length;
  const answer = w.say('agent', 'POST', `/api/boxes/${id}/acts`, { command, runId: 'run-ios' });
  await expect
    .poll(async () => (await boxFrames(id, 'box.act')).length, { timeout: 10_000 })
    .toBe(n + 1);
  const sent = (await boxFrames(id, 'box.act'))[n]?.data as Doc;
  const done = async () => {
    await w.say('device', 'POST', `/api/boxes/${id}/report`, {
      kind: 'act',
      actId: sent.actId,
      exitCode: 0,
      stdout: '',
      stderr: '',
      durationMs: 40,
    });
    return (await answer).json.act as Doc;
  };
  return { actId: sent.actId as string, done };
};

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

  it('attaches each screenshot of a flow to the issue as its own PNG, named in the act', async () => {
    await w.beat(macHealth());
    const opened = await w.say('agent', 'POST', `/api/projects/${w.projectId}/boxes`, {
      mode: 'ios',
      issueId: w.issueId,
      runId: 'run-ios',
      app,
    });
    const id = (opened.json.box as Doc).id as string;
    await w.say('device', 'POST', `/api/boxes/${id}/report`, {
      kind: 'state',
      state: 'ready',
      offer: { codec: 'jpeg-frames', width: 393, height: 852 },
    });

    const shots: Doc[] = [];
    for (const step of [['screenshot'], ['press', '@e3'], ['screenshot']]) {
      const act = await actOn(id, step);
      if (step[0] !== 'screenshot') {
        // a shot names a screenshot act still pending, and no other
        const refused = await sendShot(id, act.actId);
        expect(refused.status).toBe(409);
        expect(refused.json).toMatchObject({ code: 'BOX_SHOT_INVALID' });
        expect((await act.done()).shot).toBeNull();
        continue;
      }
      const notPng = await sendShot(id, act.actId, Buffer.from('not a picture'));
      expect(notPng.json).toMatchObject({ code: 'BOX_SHOT_INVALID' });
      const sent = await sendShot(id, act.actId);
      expect(sent.status, JSON.stringify(sent.json)).toBe(200);
      const done = await act.done();
      expect(done.shot).toEqual(sent.json.shot);
      shots.push(done);
    }
    const [first, second] = shots.map((a) => a.shot as Doc);
    expect([first?.name, second?.name]).toEqual([
      `box-${id.slice(0, 8)}-shot-${shots[0]?.seq}.png`,
      `box-${id.slice(0, 8)}-shot-${shots[1]?.seq}.png`,
    ]);
    const files = (await db.execute(sql`
      SELECT id::text, name, mime, size FROM issue_attachments
       WHERE issue_id = ${w.issueId} AND name LIKE ${`box-${id.slice(0, 8)}-shot-%`}
       ORDER BY created_at`)) as unknown as Doc[];
    expect(files).toEqual([
      { id: first?.attachmentId, name: first?.name, mime: 'image/png', size: PNG.length },
      { id: second?.attachmentId, name: second?.name, mime: 'image/png', size: PNG.length },
    ]);
    const feed = await w.say('agent', 'GET', `/api/boxes/${id}/acts`);
    const named = (feed.json.acts as Doc[]).map((a) => (a.shot as Doc | null)?.name ?? null);
    expect(named).toEqual([first?.name, null, second?.name]);
    expect((await w.say('agent', 'POST', `/api/boxes/${id}/close`, {})).status).toBe(200);
  });
});

describe("an android box's phone shot (ISS-2426)", () => {
  // ISS-2426 c4 c5: an android box's keyboard-open shot reaches the issue, a plain phone read does not
  it("attaches an android box's `phone shot --keyboard` to the issue, and no shot for `phone`", async () => {
    await w.beat(healthy());
    const opened = await w.say('agent', 'POST', `/api/projects/${w.projectId}/boxes`, {
      mode: 'android',
      issueId: w.issueId,
      runId: 'run-ios',
      viewport: { width: 360, height: 720 },
    });
    expect(opened.status, JSON.stringify(opened.json)).toBe(201);
    const id = (opened.json.box as Doc).id as string;
    await w.say('device', 'POST', `/api/boxes/${id}/report`, {
      kind: 'state',
      state: 'ready',
      offer: { codec: 'scrcpy-h264', width: 945, height: 1890 },
    });
    const read = await actOn(id, ['phone']);
    expect((await sendShot(id, read.actId)).json).toMatchObject({ code: 'BOX_SHOT_INVALID' });
    expect((await read.done()).shot).toBeNull();
    const shot = await actOn(id, ['phone', 'shot', '--keyboard']);
    const sent = await sendShot(id, shot.actId);
    expect(sent.status, JSON.stringify(sent.json)).toBe(200);
    expect((await shot.done()).shot).toEqual(sent.json.shot);
    expect((await w.say('agent', 'POST', `/api/boxes/${id}/close`, {})).status).toBe(200);
  });
});
