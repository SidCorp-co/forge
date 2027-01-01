import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  process.env.INTEGRATION_MASTER_KEY ??= Buffer.alloc(32, 5).toString('base64');
});

// the box's stream, standing in for a device that streams frames: one frame per url the box holds
const frames = vi.hoisted(() => ({ n: 0 }));
vi.mock('../../src/boxes/shot.js', () => ({
  boxShot: async () => ({
    ok: true,
    bytes: Buffer.concat([
      Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'),
      Buffer.from(String(frames.n++)),
    ]),
    mime: 'image/png',
  }),
}));

import { completeAct } from '../../src/boxes/acts.js';
import type { BoxRow } from '../../src/db/schema-boxes.js';
import { deviceRoom, roomManager } from '../../src/lib/rooms.js';
import { closeWorld, type Doc } from '../helpers/ecosystem-world.js';
import { rows } from '../helpers/factories.js';
import { type BoxWorld, boxWorld, healthy } from '../helpers/forge-box-world.js';
import { namedSecretCall } from '../helpers/named-secret.js';
import { seedProjectDocument } from '../helpers/release-world.js';

// @direct-test-of packages/core/src/boxes/sign-in.ts
// @direct-test-of packages/core/src/boxes/routes.ts
// @direct-test-of packages/core/src/boxes/acts.ts
//
// ISS-2024: a browser box had no door that took a sign-in, so a master reached a page of the running
// build and was sent to /login, and a pasted cookie would have put a session in the act record. The
// door signs the box in as a testing-profile actor with the credential read by core; the request names
// an environment and an actor, never a secret. Planted red: the same `open` without the door lands on
// /login. The planted password and the session rest in no act, answer or stored row.

vi.setConfig({ testTimeout: 90_000, hookTimeout: 120_000 });

const PASSWORD = 'Pl4nted-Member-Passw0rd-2024';
const SESSION = `sess-${randomUUID()}`;
const ENV_URL = 'https://app.contacts.example.test';

let w: BoxWorld;
let app: Server;
let appOrigin = '';
let refuseSignIn = false;
let scopedCookie = false;
let boxes: Map<string, { url: string; cookies: Map<string, string> }>;
const acts: { run: string[]; shown: string[] }[] = [];

async function startApp(): Promise<void> {
  app = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => {
      body += c;
    });
    req.on('end', () => {
      const sent = JSON.parse(body || '{}') as { password?: string };
      if (req.url !== '/api/auth/local' || sent.password !== PASSWORD || refuseSignIn) {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'INVALID_CREDENTIALS' } }));
        return;
      }
      res.writeHead(200, {
        'content-type': 'application/json',
        'set-cookie': scopedCookie
          ? `rt=${SESSION}; Path=/api/auth; Domain=api.elsewhere.test; HttpOnly`
          : `sid=${SESSION}; Path=/; HttpOnly; SameSite=Lax`,
      });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise<void>((r) => app.listen(0, '127.0.0.1', () => r()));
  const address = app.address();
  appOrigin = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
}

/** What the box's browser does with one act: the app shows /login to a browser holding no session. */
function runOnBox(boxId: string, command: string[]): string {
  const b = boxes.get(boxId) ?? {
    url: `${ENV_URL}/contacts/7`,
    cookies: new Map<string, string>(),
  };
  boxes.set(boxId, b);
  const [verb, a = '', c = '', d = ''] = command;
  if (verb === 'cookies' && a === 'set') b.cookies.set(c, d);
  if (verb === 'open') b.url = a;
  if (verb === 'get' && a === 'url') {
    return b.cookies.get('sid') === SESSION ? b.url : `${new URL(b.url).origin}/login`;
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
      const stdout = runOnBox(data.boxId, data.command);
      const [shown] = await rows<{ command: string[] }>(
        sql`SELECT command FROM box_acts WHERE id = ${data.actId}::uuid`,
      );
      acts.push({ run: data.command, shown: shown?.command ?? [] });
      await completeAct({ id: data.boxId } as BoxRow, {
        actId: data.actId,
        exitCode: 0,
        stdout,
        stderr: '',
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
    mode: 'browser',
    issueId: w.issueId,
    criterion: 1,
    runId: 'run-a',
    url: `${ENV_URL}/contacts/7`,
  });
  expect(opened.status, JSON.stringify(opened.json)).toBe(201);
  const id = (opened.json.box as Doc).id as string;
  const ready = await w.say('device', 'POST', `/api/boxes/${id}/report`, {
    kind: 'state',
    state: 'ready',
    offer: { codec: 'jpeg-frames', width: 1440, height: 900 },
  });
  expect(ready.status, JSON.stringify(ready.json)).toBe(200);
  return id;
}

const act = (id: string, command: string[]) =>
  w.say('agent', 'POST', `/api/boxes/${id}/acts`, { command, runId: 'run-a' });
const urlOn = async (id: string) =>
  ((await act(id, ['get', 'url'])).json.act as Doc).stdout as string;
const signIn = (id: string, body: Record<string, unknown>) =>
  w.say('agent', 'POST', `/api/boxes/${id}/sign-in`, { runId: 'run-a', ...body });

beforeAll(async () => {
  boxes = new Map();
  await startApp();
  w = await boxWorld();
  const put = async (path: string, body: unknown) => {
    const r = await w.say('person', 'PUT', `/api/projects/${w.projectId}/${path}`, body);
    expect(r.status, JSON.stringify(r.json)).toBeLessThan(300);
  };
  const member = await namedSecretCall(
    w.projectId,
    'qa',
    'member',
    JSON.stringify({
      email: 'member@contacts.test',
      password: PASSWORD,
      loginRoute: `${appOrigin}/api/auth/local`,
    }),
  );
  const written = await w.say('person', member.method, member.path, member.body);
  expect(written.status, JSON.stringify(written.json)).toBeLessThan(300);
  await put('testing-profiles/qa', {
    baseRevision: null,
    document: {
      $schema: 'https://forge.sidcorp.co/schemas/testing-profile-v1.json',
      version: 1,
      id: 'qa',
      actors: { member: { role: 'project-member', credential: 'secret://qa/member' } },
      services: {},
      limits: [],
    },
  });
  const ownerId = (
    await rows<{ created_by: string }>(
      sql`SELECT created_by_id AS created_by FROM issues WHERE id = ${w.issueId}::uuid`,
    )
  )[0]?.created_by as string;
  await seedProjectDocument(w.projectId, ownerId, {
    environments: {
      dev: {
        tier: 'production',
        deploysFrom: 'main',
        deployment: { mode: 'external' },
        testing: 'qa',
        url: ENV_URL,
      },
      demo: {
        tier: 'preview',
        deploysFrom: 'main',
        deployment: { mode: 'external' },
        url: 'https://demo.contacts.example.test',
      },
    },
    extra: { contentLanguage: 'en' },
  });
  roomManager.subscribe(device as never, deviceRoom(w.deviceId));
}, 120_000);

afterAll(async () => {
  roomManager.removeAll(device as never);
  await new Promise((r) => app.close(r));
  await closeWorld();
});

describe('a box is signed in with no secret in an act (ISS-2024)', () => {
  it('lands on /login without the door, and on the signed-in page with it, the shot attached', async () => {
    const id = await runningBox();
    // planted red: the call a master made, an open of the page, lands on the sign-in page
    await act(id, ['open', `${ENV_URL}/contacts/7`]);
    expect(await urlOn(id)).toBe(`${ENV_URL}/login`);

    acts.length = 0;
    const done = await signIn(id, { environment: 'dev', path: '/contacts/7' });
    expect(done.status, JSON.stringify(done.json)).toBe(200);
    expect(done.json.signIn).toMatchObject({
      environment: 'dev',
      actor: 'member',
      landedAt: `${ENV_URL}/contacts/7`,
      shotWhy: null,
      shot: {
        name: expect.stringMatching(new RegExp(`^box-${id.slice(0, 8)}-signin-[a-z0-9]+\\.png$`)),
        attachmentId: expect.any(String),
      },
    });
    expect(await urlOn(id)).toBe(`${ENV_URL}/contacts/7`);

    // the screenshot is attached to the box's issue
    const attached = await rows<{ name: string }>(
      sql`SELECT name FROM issue_attachments WHERE id = ${(done.json.signIn as Doc).shot.attachmentId}::uuid`,
    );
    expect(attached).toHaveLength(1);

    // the session reached the box; no act, answer or stored row holds it, nor the password
    const placed = acts.filter((a) => a.run[0] === 'cookies');
    expect(placed.map((a) => a.run.slice(0, 4))).toEqual([['cookies', 'set', 'sid', SESSION]]);
    expect(placed[0]?.shown).toContain('[session]');
    expect(JSON.stringify(acts.map((a) => a.shown))).not.toContain(SESSION);
    expect(JSON.stringify(done.json)).not.toContain(SESSION);
    expect(JSON.stringify(done.json)).not.toContain(PASSWORD);
    const feed = await w.say('agent', 'GET', `/api/boxes/${id}/acts`);
    expect(JSON.stringify(feed.json)).not.toContain(SESSION);
    expect(await rowsHolding(SESSION)).toEqual([]);
    expect(await rowsHolding(PASSWORD)).toEqual([]);
  });

  it('refuses an environment, a profile or an actor the project does not hold, naming what it holds', async () => {
    const id = await runningBox();
    const missing = await signIn(id, { environment: 'staging' });
    expect(missing.status).toBe(409);
    expect(JSON.stringify(missing.json)).toContain('BOX_SIGN_IN_NOT_HELD');
    expect(JSON.stringify(missing.json)).toContain(
      'dev: an address, testing profile qa (actors: member)',
    );
    expect(JSON.stringify(missing.json)).toContain('demo: an address, no testing profile');

    const noProfile = await signIn(id, { environment: 'demo' });
    expect(noProfile.status).toBe(409);
    expect(JSON.stringify(noProfile.json)).toContain('BOX_SIGN_IN_NOT_HELD');
    expect(JSON.stringify(noProfile.json)).toContain('demo: an address, no testing profile');

    const actor = await signIn(id, { environment: 'dev', as: 'owner' });
    expect(actor.status).toBe(409);
    expect(JSON.stringify(actor.json)).toContain('owner is no actor of testing profile qa');
    expect(JSON.stringify(actor.json)).toContain('it declares member');

    const outside = await signIn(id, { environment: 'dev', path: '//evil.example.test/x' });
    expect(outside.status).toBe(400);
    // nothing was placed on the box by any refusal
    expect(await urlOn(id)).toContain('/login');
  });

  it('refuses a sign-in the app turns down, saying so, and leaves the box on /login', async () => {
    const id = await runningBox();
    refuseSignIn = true;
    try {
      const done = await signIn(id, { environment: 'dev', path: '/contacts/7' });
      expect(done.status).toBe(409);
      expect(JSON.stringify(done.json)).toContain('BOX_SIGN_IN_FAILED');
      expect(JSON.stringify(done.json)).toContain('answered 401');
      expect(JSON.stringify(done.json)).not.toContain(PASSWORD);
    } finally {
      refuseSignIn = false;
    }
  });

  it('names the cookie part it could not place when the build still asks to sign in (ISS-2402 c3)', async () => {
    const id = await runningBox();
    scopedCookie = true;
    try {
      const done = await signIn(id, { environment: 'dev', path: '/contacts/7' });
      expect(done.status).toBe(409);
      const said = JSON.stringify(done.json);
      expect(said).toContain('BOX_SIGN_IN_FAILED');
      expect(said).toContain('cookie rt (domain api.elsewhere.test does not cover');
      expect(said).toContain('path /api/auth, which /contacts/7 is not under');
      expect(said).toContain('not Secure');
      expect(said).not.toContain(SESSION);
    } finally {
      scopedCookie = false;
    }
  });

  it('refuses a box that is not a running browser box', async () => {
    const opened = await w.say('agent', 'POST', `/api/projects/${w.projectId}/boxes`, {
      mode: 'android',
      issueId: w.issueId,
      criterion: 1,
      runId: 'run-a',
    });
    const id = (opened.json.box as Doc).id as string;
    const done = await signIn(id, { environment: 'dev' });
    expect(done.status).toBe(409);
    expect(JSON.stringify(done.json)).toContain('BOX_MODE_UNAVAILABLE');
  });
});
