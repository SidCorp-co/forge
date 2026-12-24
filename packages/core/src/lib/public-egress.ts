// A call core makes on an address a person typed (ISS-2237): a connection's server, a product API.
// The name is resolved here, every answer must be public (no loopback, private, link-local,
// carrier-grade NAT, multicast or reserved range, the cloud metadata address included), and the
// socket is opened to the address that was checked, so a second lookup cannot swap it. A redirect
// is handed back as the answer, never followed: its target is a new address nobody checked.

import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { Readable } from 'node:stream';

/** Every range a public page is never served from. */
const NOT_PUBLIC = (() => {
  const list = new BlockList();
  for (const [net, bits] of [
    ['0.0.0.0', 8],
    ['10.0.0.0', 8],
    ['100.64.0.0', 10],
    ['127.0.0.0', 8],
    ['169.254.0.0', 16],
    ['172.16.0.0', 12],
    ['192.0.0.0', 24],
    ['192.0.2.0', 24],
    ['192.168.0.0', 16],
    ['198.18.0.0', 15],
    ['198.51.100.0', 24],
    ['203.0.113.0', 24],
    ['224.0.0.0', 4],
    ['240.0.0.0', 4],
  ] as const) {
    list.addSubnet(net, bits, 'ipv4');
  }
  for (const [net, bits] of [
    ['::', 128],
    ['::1', 128],
    ['64:ff9b::', 96],
    ['100::', 64],
    ['2001:db8::', 32],
    ['fc00::', 7],
    ['fe80::', 10],
    ['ff00::', 8],
  ] as const) {
    list.addSubnet(net, bits, 'ipv6');
  }
  return list;
})();

export function isPublicAddress(address: string): boolean {
  // an IPv4 address written as IPv6 is judged as the IPv4 address it is; a hex-written one is refused
  const mapped = /^::ffff:(.+)$/i.exec(address);
  if (mapped) return isIP(mapped[1] ?? '') === 4 && isPublicAddress(mapped[1] ?? '');
  const family = isIP(address);
  if (family === 0) return false;
  return !NOT_PUBLIC.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

/** A call refused before any byte left: what was wrong with the address, by name. */
export class PublicEgressRefused extends Error {
  readonly code = 'PUBLIC_EGRESS_REFUSED';
  constructor(detail: string) {
    super(detail);
    this.name = 'PublicEgressRefused';
  }
}

export interface Resolved {
  address: string;
  family: number;
}

export interface PublicFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  signal?: AbortSignal;
  /** A test's own resolver; the default asks the system's. */
  resolve?: (host: string) => Promise<Resolved[]>;
  /** A test's own judge of an address; the default is {@link isPublicAddress}. */
  isPublic?: (address: string) => boolean;
}

const NO_BODY_STATUS = new Set([101, 204, 205, 304]);

/**
 * `fetch` for an address a person typed: the name resolved and every answer held public, the
 * socket opened to the address checked, the redirect (a 3xx) handed back unfollowed. A refusal is
 * a {@link PublicEgressRefused} thrown before any byte is sent.
 */
export async function publicFetch(
  input: string | URL,
  init: PublicFetchInit = {},
): Promise<Response> {
  const isPublic = init.isPublic ?? isPublicAddress;
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new PublicEgressRefused(`${String(input)} is not a URL`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new PublicEgressRefused(
      `${url.protocol} is not http(s); only an http(s) address is called`,
    );
  }
  if (url.username || url.password) {
    throw new PublicEgressRefused('a URL carrying credentials is not called');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const answers: Resolved[] = isIP(host)
    ? [{ address: host, family: isIP(host) }]
    : await (init.resolve ?? ((h) => dnsLookup(h, { all: true })))(host).catch(() => []);
  if (answers.length === 0) throw new PublicEgressRefused(`${host} does not resolve`);
  const inside = answers.find((a) => !isPublic(a.address));
  if (inside) {
    throw new PublicEgressRefused(
      `${host} resolves to ${inside.address}, which is not a public address; only a public address is called`,
    );
  }
  const target = answers[0] as Resolved;
  const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise<Response>((resolve, reject) => {
    const req = send(
      url,
      {
        method: init.method ?? 'GET',
        headers: init.headers,
        // connect to the address just checked, never to a second answer for the same name
        lookup: ((_h: string, o: { all?: boolean }, cb: (...a: unknown[]) => void) =>
          o.all
            ? cb(null, [{ address: target.address, family: target.family }])
            : cb(null, target.address, target.family)) as never,
        ...(init.signal ? { signal: init.signal } : {}),
      },
      (res) => {
        const headers = new Headers();
        for (const [name, value] of Object.entries(res.headers)) {
          for (const v of Array.isArray(value) ? value : value === undefined ? [] : [value]) {
            headers.append(name, v);
          }
        }
        const status = res.statusCode ?? 0;
        resolve(
          new Response(
            NO_BODY_STATUS.has(status) ? null : (Readable.toWeb(res) as ReadableStream),
            {
              status,
              headers,
            },
          ),
        );
      },
    );
    req.on('error', reject);
    if (init.body !== undefined) req.write(init.body);
    req.end();
  });
}
