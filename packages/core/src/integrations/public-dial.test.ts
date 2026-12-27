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
