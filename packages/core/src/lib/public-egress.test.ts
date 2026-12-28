// deployment's network (or is made to, between the check and the dial) reaches nothing.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { isPublicAddress, publicFetch } from './public-egress.js';

let server: Server | undefined;
afterEach(async () => {
  await new Promise<void>((done) => (server ? server.close(() => done()) : done()));
  server = undefined;
});

async function listen(handler: Parameters<typeof createServer>[1]) {
  const seen: { host: string | undefined; url: string | undefined }[] = [];
  const opened = createServer((req, res) => {
    seen.push({ host: req.headers.host, url: req.url });
    handler?.(req, res);
  });
  server = opened;
  await new Promise<void>((ok) => opened.listen(0, '127.0.0.1', ok));
  return { port: (opened.address() as AddressInfo).port, seen };
}

describe('isPublicAddress', () => {
  it('judges the address, mapped IPv4 included', () => {
    expect(isPublicAddress('8.8.8.8')).toBe(true);
    expect(isPublicAddress('2606:4700:4700::1111')).toBe(true);
    for (const inside of [
      '127.0.0.1',
      '10.1.2.3',
      '169.254.169.254',
      '::1',
      '::ffff:127.0.0.1',
      'fd00::1',
      'nonsense',
    ]) {
      expect(isPublicAddress(inside), inside).toBe(false);
    }
  });

  // the dial-time answer is the save-time one (`@forge/contracts/public-url`): a tunnel prefix
  // or an IPv4-compatible spelling of 127.0.0.1 reaches the deployment's own network
  it('refuses 6to4, Teredo and every address outside 2000::/3, as the save-time check does', () => {
    for (const inside of [
      '2002:7f00:1::',
      '2001:0:4136:e378::1',
      '::7f00:1',
      '64:ff9b::7f00:1',
      '::ffff:7f00:1',
      'fe80::1%eth0',
    ]) {
      expect(isPublicAddress(inside), inside).toBe(false);
    }
    expect(isPublicAddress('2a00:1450:4001:80b::200e')).toBe(true);
  });
});

describe('publicFetch', () => {
  it('refuses a literal inside address before any socket is opened', async () => {
    const { port, seen } = await listen((_q, r) => r.end('secret'));
    await expect(publicFetch(`http://127.0.0.1:${port}/`)).rejects.toMatchObject({
      code: 'PUBLIC_EGRESS_REFUSED',
    });
    expect(seen).toEqual([]);
  });

  it('refuses a public-looking name that resolves to an inside address', async () => {
    const { port, seen } = await listen((_q, r) => r.end('secret'));
    const resolve = async () => [{ address: '127.0.0.1', family: 4 }];
    await expect(publicFetch(`http://rebind.example.test:${port}/`, { resolve })).rejects.toThrow(
      /not a public address/,
    );
    expect(seen).toEqual([]);
  });

  it('refuses a name when any one of its answers is inside', async () => {
    const resolve = async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '10.0.0.7', family: 4 },
    ];
    await expect(publicFetch('http://mixed.example.test/', { resolve })).rejects.toMatchObject({
      code: 'PUBLIC_EGRESS_REFUSED',
    });
  });

  it('refuses a name that does not resolve', async () => {
    await expect(
      publicFetch('http://gone.example.test/', { resolve: async () => [] }),
    ).rejects.toThrow(/does not resolve/);
  });

  it('refuses a scheme other than http(s) and a URL carrying credentials', async () => {
    await expect(publicFetch('file:///etc/passwd')).rejects.toMatchObject({
      code: 'PUBLIC_EGRESS_REFUSED',
    });
    await expect(publicFetch('http://u:p@example.com/')).rejects.toMatchObject({
      code: 'PUBLIC_EGRESS_REFUSED',
    });
  });

  it('connects to the address it checked, with the name as Host, and asks the resolver once', async () => {
    const { port, seen } = await listen((_q, r) => r.end('hello'));
    let asked = 0;
    const resolve = async () => {
      asked += 1;
      return [{ address: '127.0.0.1', family: 4 }];
    };
    // the dial leg is the subject here: the check is told this address is public
    const res = await publicFetch(`http://pinned.example.test:${port}/x?y=1`, {
      resolve,
      isPublic: () => true,
      method: 'POST',
      headers: { 'x-probe': '1' },
      body: 'payload',
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('hello');
    expect(asked).toBe(1);
    expect(seen).toEqual([{ host: `pinned.example.test:${port}`, url: '/x?y=1' }]);
  });

  it('hands a redirect back unfollowed, whatever it points at', async () => {
    const { port, seen } = await listen((_q, r) => {
      r.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data' });
      r.end();
    });
    const res = await publicFetch(`http://hop.example.test:${port}/`, {
      resolve: async () => [{ address: '127.0.0.1', family: 4 }],
      isPublic: () => true,
    });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('http://169.254.169.254/latest/meta-data');
    expect(seen).toHaveLength(1);
  });

  it('honours an abort signal', async () => {
    const { port } = await listen(() => undefined);
    const ctl = new AbortController();
    const pending = publicFetch(`http://slow.example.test:${port}/`, {
      resolve: async () => [{ address: '127.0.0.1', family: 4 }],
      isPublic: () => true,
      signal: ctl.signal,
    });
    setTimeout(() => ctl.abort(), 50);
    await expect(pending).rejects.toThrow();
  });
});
