import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 7).toString('base64');
});

vi.mock('../../src/boxes/shot.js', () => ({
  boxShot: async () => ({
    ok: true,
    bytes: Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'),
    mime: 'image/png',
  }),
}));

import { closeRunSession } from '../../src/devices/run-session.js';
import { deviceRoom, roomManager } from '../../src/lib/rooms.js';
import { userToken } from '../helpers/api.js';
import { closeWorld, type Doc, requester } from '../helpers/ecosystem-world.js';
import {
  addProjectMember,
  createTestRunSession,
  createTestUser,
  rows,
} from '../helpers/factories.js';
import { type BoxWorld, boxWorld, healthy } from '../helpers/forge-box-world.js';

// @direct-test-of packages/core/src/boxes/acts.ts
// @direct-test-of packages/core/src/boxes/read.ts
// @direct-test-of packages/core/src/boxes/redact.ts
// @direct-test-of packages/core/src/boxes/routes.ts
// @direct-test-of packages/core/src/project-config/handed-secrets.ts
// @direct-test-of packages/core/src/devices/run-session.ts
// @direct-test-of packages/core/src/outbox/service.ts
//
// ISS-2356: a device judge typed a test password Forge handed its run into an app's Email field, and
// the box's snapshot stored that field's value in the act record in plain text. Every value a run of
// the project was handed now reads as `[secret <name>]` in the act's command, its output, the feed
// and the run's report, before any of them is stored; and a project admin redacts a field already
// stored. Planted red: on the code before, the typed password rests in box_acts and the outbox frame,
// and no door redacts a stored field. Every planted value is descriptive, never real-shaped.

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const PASSWORD = 'planted-handed-employee-password-for-mask';
const TOKEN = 'planted-handed-plain-secret-for-mask';
const UNHANDED = 'planted-unhanded-legacy-leak-for-redaction';
const MASK = '[secret test/stg-employee]';

let w: BoxWorld;
let memberSay: ReturnType<typeof requester>;
let ownerId = '';
const fields = new Map<string, string>();

/** The app on the box: a fill puts a value in a field, a snapshot reads every field back. */
function runOnBox(command: string[]): string {
  const [verb, ref = '', value = ''] = command;
  if (verb === 'fill') fields.set(ref, value);
  if (verb === 'snapshot') {
    return [...fields].map(([r, v]) => `- textbox "Email" [ref=${r.slice(1)}]: ${v}`).join('\n');
  }
  return '';
}

const device = {
  readyState: 1,
  send(payload: string) {
    const { event, data } = JSON.parse(payload) as {
      event: string;
      data: { boxId: string; actId: string; command: string[] };
    };
    if (event !== 'box.act') return;
    setImmediate(async () => {
      await w.say('device', 'POST', `/api/boxes/${data.boxId}/report`, {
        kind: 'act',
        actId: data.actId,
        exitCode: 0,
        stdout: runOnBox(data.command),
        stderr: data.command[0] === 'fill' ? `typed ${data.command[2]}` : '',
        durationMs: 3,
      });
    });
  },
};

async function rowsHolding(value: string): Promise<string[]> {
  const tables = await rows<{ s: string; t: string }>(sql`
    SELECT table_schema AS s, table_name AS t FROM information_schema.tables
     WHERE table_type = 'BASE TABLE' AND table_schema IN ('public', 'pgboss')`);
  const held: string[] = [];
  for (const { s, t } of tables) {
    const [hit] = await rows<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM ${sql.identifier(s)}.${sql.identifier(t)} r
           WHERE r::text LIKE ${`%${value}%`}`,
    );
    if ((hit?.n ?? 0) > 0) held.push(`${s}.${t}`);
  }
  return held;
}

async function runningBox(): Promise<string> {
  await w.beat(healthy());
  const opened = await w.say('agent', 'POST', `/api/projects/${w.projectId}/boxes`, {
    mode: 'android',
    issueId: w.issueId,
    criterion: 1,
    runId: 'run-judge',
  });
  expect(opened.status, JSON.stringify(opened.json)).toBe(201);
  const id = (opened.json.box as Doc).id as string;
  const ready = await w.say('device', 'POST', `/api/boxes/${id}/report`, {
    kind: 'state',
    state: 'ready',
    offer: { codec: 'scrcpy-h264', width: 1080, height: 2400 },
  });
  expect(ready.status, JSON.stringify(ready.json)).toBe(200);
  return id;
}

const act = async (id: string, command: string[]) => {
  const r = await w.say('agent', 'POST', `/api/boxes/${id}/acts`, { command, runId: 'run-judge' });
  expect(r.status, JSON.stringify(r.json)).toBe(200);
  return r.json.act as Doc;
};

/** The record every door that hands a run a secret writes (`testing-secrets.ts:resolveTestingSecrets`). */
async function handTheRun(ref: string): Promise<void> {
  await rows(sql`
    INSERT INTO project_variable_events (project_id, act, key, environment, detail)
    VALUES (${w.projectId}, 'delivered', ${ref}, 'dev',
            ${JSON.stringify({ testingRead: { reader: 'run', run: 'run-judge', profile: 'qa' } })}::jsonb)
    RETURNING id`);
}

beforeAll(async () => {
  w = await boxWorld();
  ownerId = (
    await rows<{ id: string }>(
      sql`SELECT created_by_id AS id FROM issues WHERE id = ${w.issueId}::uuid`,
    )
  )[0]?.id as string;
  const put = async (path: string, value: string) => {
    const r = await w.say('person', 'PUT', `/api/projects/${w.projectId}/${path}`, { value });
    expect(r.status, JSON.stringify(r.json)).toBeLessThan(300);
  };
  await put(
    'variables/secrets/test/stg-employee',
    JSON.stringify({ email: 'judge.employee@example.test', password: PASSWORD }),
  );
  await put('variables/secrets/test/plain-token', TOKEN);
  await handTheRun('secret://test/stg-employee');
  await handTheRun('secret://test/plain-token');
  const member = (await createTestUser({ verified: true })).id;
  await addProjectMember(w.projectId, member, 'member');
  memberSay = requester(w.app as never, { member: await userToken(member) });
  roomManager.subscribe(device as never, deviceRoom(w.deviceId));
}, 120_000);

afterAll(async () => {
  roomManager.removeAll(device as never);
  await closeWorld();
});

describe('a value Forge handed a run is stored and shown only as its mask (ISS-2356)', () => {
  it('masks a handed password typed into an Email field in the act, the snapshot and the feed', async () => {
    const id = await runningBox();
    const typed = await act(id, ['fill', '@e3', PASSWORD]);
    expect(typed.command).toEqual(['fill', '@e3', MASK]);
    expect(typed.stderr).toBe(`typed ${MASK}`);
    // the box got the real value: its snapshot reads it back, and the record holds the mask
    expect(fields.get('@e3')).toBe(PASSWORD);
    const shot = await act(id, ['snapshot']);
    expect(shot.stdout).toBe(`- textbox "Email" [ref=e3]: ${MASK}`);

    await act(id, ['fill', '@e4', `search ${TOKEN} now`]);
    const second = await act(id, ['snapshot']);
    expect(second.stdout).toContain(`search [secret test/plain-token] now`);

    const feed = await w.say('agent', 'GET', `/api/boxes/${id}/acts`);
    expect(JSON.stringify(feed.json)).toContain(MASK);
    expect(JSON.stringify(feed.json)).not.toContain(PASSWORD);
    expect(JSON.stringify(feed.json)).not.toContain(TOKEN);
    expect(await rowsHolding(PASSWORD)).toEqual([]);
    expect(await rowsHolding(TOKEN)).toEqual([]);
  });

  it("masks a handed value in the run's report before it is stored", async () => {
    const runId = await createTestRunSession(w.projectId, w.deviceId, new Date(), null);
    const [session] = await rows<{ id: string }>(
      sql`SELECT id FROM agent_sessions WHERE pipeline_run_id = ${runId}::uuid`,
    );
    await closeRunSession({
      deviceId: w.deviceId,
      sessionId: session?.id as string,
      outcome: 'died',
      detail: `the judge typed ${PASSWORD} into the Email field and stopped`,
    });
    const [stored] = await rows<{ detail: string }>(
      sql`SELECT failure_detail AS detail FROM agent_sessions WHERE id = ${session?.id}::uuid`,
    );
    expect(stored?.detail).toBe(`the judge typed ${MASK} into the Email field and stopped`);
    expect(await rowsHolding(PASSWORD)).toEqual([]);
  });

  it('lets a project admin redact a stored field, recorded with who, when and why; a member is refused', async () => {
    const id = await runningBox();
    // a value no run was handed is stored as typed, as every act was before masking began
    const typed = await act(id, ['fill', '@e5', UNHANDED]);
    const shot = await act(id, ['snapshot']);
    expect(String(shot.stdout)).toContain(UNHANDED);
    expect(await rowsHolding(UNHANDED)).toContain('public.box_acts');

    const refused = await memberSay('member', 'POST', `/api/boxes/${id}/acts/${shot.id}/redact`, {
      field: 'stdout',
      why: 'a value typed into a field',
    });
    expect(refused.status).toBe(403);
    expect(JSON.stringify(refused.json)).toContain('project.admin');

    const redact = (actId: string, field: string) =>
      w.say('person', 'POST', `/api/boxes/${id}/acts/${actId}/redact`, {
        field,
        why: 'a test password typed into a field',
      });
    const out = await redact(shot.id as string, 'stdout');
    expect(out.status, JSON.stringify(out.json)).toBe(200);
    expect((out.json.act as Doc).stdout).toBe('[redacted]');
    const cmd = await redact(typed.id as string, 'command');
    expect(cmd.status, JSON.stringify(cmd.json)).toBe(200);
    expect((cmd.json.act as Doc).command).toEqual(['fill', '[redacted]']);
    const err = await redact(typed.id as string, 'stderr');
    expect(err.status, JSON.stringify(err.json)).toBe(200);

    const feed = await w.say('agent', 'GET', `/api/boxes/${id}/acts`);
    const acts = feed.json.acts as Doc[];
    const read = acts.find((a) => a.id === typed.id) as Doc;
    expect(read.redactions).toEqual([
      {
        field: 'command',
        by: ownerId,
        at: expect.any(String),
        why: 'a test password typed into a field',
      },
      {
        field: 'stderr',
        by: ownerId,
        at: expect.any(String),
        why: 'a test password typed into a field',
      },
    ]);
    expect(JSON.stringify(feed.json)).not.toContain(UNHANDED);
    expect(await rowsHolding(UNHANDED)).toEqual([]);
  });
});
