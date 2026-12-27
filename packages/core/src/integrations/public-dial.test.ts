// A client of a typed address dials only a public one, redirects included (ISS-2292 c10).

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { guardedFetchWith } from '../lib/public-egress.js';
import { probeHealth } from './deploy/coolify/health-probe.js';
import { trySignIn } from './deploy/sign-in-probe.js';
import { relayToUpstream } from './mcp-relay.js';
import { fetchAttachment } from './rocketchat/attachment-fetch.js';
import { RocketChatDdpClient } from './rocketchat/ddp-client.js';
import { fetchOwnIdentity } from './rocketchat/rest-client.js';

let server: Server;
let port = 0;
let seen: string[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    seen.push(`${req.headers.host}${req.url}`);
    if (req.url === '/hop') {
      res.writeHead(302, { location: `http://127.0.0.2:${port}/inside` }).end();
    } else if (req.url === '/name-hop') {
      res.writeHead(302, { location: `http://inside.example:${port}/inside` }).end();
    } else res.end('{"ok":true}');
  });
  server.on('upgrade', (req, socket) => {
    seen.push(`upgrade ${req.url}`);
    socket.destroy();
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  port = (server.address() as AddressInfo).port;
});

afterAll(() => server.close());
beforeEach(() => {
  seen = [];
});

const stand = (host = '127.0.0.1') => `http://${host}:${port}`;
const auth = (host?: string) => ({ serverUrl: stand(host), authToken: 't', userId: 'u' });

const calls: [string, (host: string) => Promise<unknown>][] = [
  ['coolify health probe', (h) => probeHealth(`${stand(h)}/health`)],
  [
    'sign-in probe',
    (h) =>
      trySignIn({ email: 'a@b.co', password: 'x' } as never, new URL(`${stand(h)}/api/sign-in`)),
  ],
  [
    'MCP relay',
    (h) =>
      relayToUpstream(
        { url: `${stand(h)}/mcp`, headers: {} },
        {
          method: 'GET',
          header: () => undefined,
          paramHeaders: [],
          signal: AbortSignal.timeout(2000),
        },
      ),
  ],
  ['rocketchat REST', (h) => fetchOwnIdentity(auth(h))],
  ['rocketchat attachment', (h) => fetchAttachment(auth(h), `${stand(h)}/file`, 1000)],
  [
    'rocketchat socket',
    (h) =>
      new RocketChatDdpClient({
        ...auth(h),
        onMessage: () => {},
      } as never).connect(),
  ],
];

describe('a client of a typed address', () => {
  it.each(calls)('%s reaches no loopback address, by number or by name', async (_name, call) => {
    for (const host of ['127.0.0.1', 'localhost']) {
      await call(host).catch(() => {});
    }
    expect(seen, 'OUTBOUND_DIALS_INSIDE').toEqual([]);
  });
});

describe('a redirect to another origin carries no credential (ISS-2292 c10)', () => {
  const stands: Server[] = [];
  const ports: number[] = [];
  let got: { method: string; headers: Record<string, unknown>; body: string }[] = [];

  beforeAll(async () => {
    for (const n of [0, 1]) {
      const stand = createServer((req, res) => {
        const asked = new URL(req.url ?? '/', 'http://x').searchParams;
        const to = req.url === '/loop' ? '/loop' : asked.get('to');
        if (to) {
          req.resume();
          res.writeHead(Number(asked.get('status') ?? 302), { location: to }).end();
          return;
        }
        const chunks: Buffer[] = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          const body = Buffer.concat(chunks).toString();
          got.push({ method: req.method ?? '', headers: req.headers, body });
          res.end('ok');
        });
      });
      stands.push(stand);
      await new Promise<void>((done) => stand.listen(0, '127.0.0.1', done));
      ports[n] = (stand.address() as AddressInfo).port;
    }
  });
  afterAll(() => {
    for (const s of stands) s.close();
  });
  beforeEach(() => {
    got = [];
  });

  const get = guardedFetchWith({
    isPublic: (a) => a === '127.0.0.1',
    resolve: async () => [{ address: '127.0.0.1', family: 4 }],
  });
  const credentials = {
    Authorization: 'Bearer s',
    Cookie: 'sid=s',
    'PRIVATE-TOKEN': 's',
    'X-API-Key': 's',
    'X-Auth-Token': 's',
    'X-Vendor-Key': 's',
  };
  const at = (host: string, path: string, n = 0) => `http://${host}:${ports[n]}${path}`;
  const hop = (to: string, status = 302) =>
    at('a.example', `/go?status=${status}&to=${encodeURIComponent(to)}`);
  const held = () =>
    Object.keys(credentials).filter((name) => got[0]?.headers[name.toLowerCase()] !== undefined);
  const send = (url: string, init: RequestInit = {}) =>
    get(url, {
      headers: { ...credentials, accept: 'text/plain' },
      credentialHeaders: ['X-Vendor-Key'],
      ...init,
    });

  it.each([
    ['host', () => at('b.example', '/end')],
    ['port', () => at('a.example', '/end', 1)],
  ])('drops every one of them when the %s changes', async (_part, to) => {
    await send(hop(to()));
    expect(got, 'the redirect was followed').toHaveLength(1);
    expect(held(), 'CREDENTIAL_CROSSED_ORIGIN').toEqual([]);
    expect(got[0]?.headers.accept).toBe('text/plain');
  });

  it('keeps them within the origin, and stays stripped once it has left', async () => {
    await send(hop('/end'));
    expect(held()).toHaveLength(Object.keys(credentials).length);
    got = [];
    const back = at('a.example', '/end');
    await send(hop(at('b.example', `/go?to=${encodeURIComponent(back)}`)));
    expect(held(), 'CREDENTIAL_CROSSED_ORIGIN').toEqual([]);
  });

  it('keeps a POST body over a 307 and turns a 303 into a GET with none', async () => {
    const post = { method: 'POST', body: 'payload' };
    await send(hop('/end', 307), post);
    expect(got[0]).toMatchObject({ method: 'POST', body: 'payload' });
    got = [];
    await send(hop('/end', 303), post);
    expect(got[0]).toMatchObject({ method: 'GET', body: '' });
  });

  it('streams a request body it was handed, and resends it over no redirect', async () => {
    const open = () =>
      new ReadableStream({
        start: (c) => c.enqueue(new TextEncoder().encode('pack')),
      });
    const posted = (path: string, body: ReadableStream) =>
      get(
        new Request(at('a.example', path), {
          method: 'POST',
          body,
          duplex: 'half',
          signal: AbortSignal.timeout(2000),
        } as RequestInit),
      );
    // the body never ends: a redirect is answered only to a sender that does not wait for its end
    await expect(posted('/go?status=307&to=%2Fend', open())).rejects.toMatchObject({
      code: 'PUBLIC_EGRESS_REFUSED',
    });
  });

  it('refuses a redirect loop by name', async () => {
    await expect(send(at('a.example', '/loop'))).rejects.toMatchObject({
      code: 'PUBLIC_EGRESS_REFUSED',
    });
  });
});

describe('a redirect is checked as the first address was', () => {
  const get = guardedFetchWith({
    isPublic: (a) => a === '127.0.0.1',
    resolve: async (h) => [
      { address: h === 'inside.example' ? '10.0.0.7' : '127.0.0.1', family: 4 },
    ],
  });

  it('dials a public name and follows nothing inside', async () => {
    await expect((await get(`${stand('ok.example')}/`)).json()).resolves.toEqual({ ok: true });
    for (const path of ['/hop', '/name-hop']) {
      await expect(get(`${stand('ok.example')}${path}`)).rejects.toMatchObject({
        code: 'PUBLIC_EGRESS_REFUSED',
      });
    }
    expect(seen.filter((s) => s.endsWith('/inside'))).toEqual([]);
  });
});
