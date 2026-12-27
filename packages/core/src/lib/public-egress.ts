import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import { Readable } from 'node:stream';
import { Agent, buildConnector } from 'undici';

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
  const mapped = /^::ffff:(.+)$/i.exec(address);
  if (mapped) return isIP(mapped[1] ?? '') === 4 && isPublicAddress(mapped[1] ?? '');
  const family = isIP(address);
  if (family === 0) return false;
  return !NOT_PUBLIC.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

const refused = (detail: string): Error =>
  Object.assign(new Error(detail), { name: 'PublicEgressRefused', code: 'PUBLIC_EGRESS_REFUSED' });

export interface Resolved {
  address: string;
  family: number;
}

export interface PublicFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
  signal?: AbortSignal;
  resolve?: (host: string) => Promise<Resolved[]>;
  isPublic?: (address: string) => boolean;
}

const NO_BODY_STATUS = new Set([101, 204, 205, 304]);

export async function publicFetch(
  input: string | URL,
  init: PublicFetchInit = {},
): Promise<Response> {
  const isPublic = init.isPublic ?? isPublicAddress;
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw refused(`${String(input)} is not a URL`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw refused(`${url.protocol} is not http(s); only an http(s) address is called`);
  }
  if (url.username || url.password) {
    throw refused('a URL carrying credentials is not called');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const answers: Resolved[] = isIP(host)
    ? [{ address: host, family: isIP(host) }]
    : await (init.resolve ?? ((h) => dnsLookup(h, { all: true })))(host).catch(() => []);
  if (answers.length === 0) throw refused(`${host} does not resolve`);
  const inside = answers.find((a) => !isPublic(a.address));
  if (inside) {
    throw refused(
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

export interface EgressRule {
  resolve?: (host: string) => Promise<Resolved[]>;
  isPublic?: (address: string) => boolean;
}

const insideRefusal = (host: string, address: string): Error =>
  refused(
    `${host} resolves to ${address}, which is not a public address; only a public address is called`,
  );

export function literalRefusal(hostname: string, rule: EgressRule = {}): Error | null {
  const host = hostname.replace(/^\[|\]$/g, '');
  if (!isIP(host) || (rule.isPublic ?? isPublicAddress)(host)) return null;
  return insideRefusal(host, host);
}

export function publicLookup(rule: EgressRule = {}): LookupFunction {
  const isPublic = rule.isPublic ?? isPublicAddress;
  const resolve = rule.resolve ?? ((h: string) => dnsLookup(h, { all: true }));
  return ((host: string, options: { all?: boolean }, cb: (...a: unknown[]) => void) => {
    resolve(host).then(
      (answers) => {
        const inside = answers.find((a) => !isPublic(a.address));
        const first = answers[0];
        if (inside) cb(insideRefusal(host, inside.address));
        else if (!first) cb(refused(`${host} does not resolve`));
        else if (options.all) cb(null, answers);
        else cb(null, first.address, first.family);
      },
      () => cb(refused(`${host} does not resolve`)),
    );
  }) as LookupFunction;
}

const CREDENTIAL_HEADERS = [
  'authorization',
  'cookie',
  'proxy-authorization',
  'private-token',
  'x-api-key',
  'x-auth-token',
  'x-user-id',
];

export type GuardedInit = RequestInit & { credentialHeaders?: readonly string[] };
type GuardedFetch = (input: string | URL | Request, init?: GuardedInit) => Promise<Response>;

const MAX_REDIRECTS = 20;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

type Send = (url: string, init: RequestInit) => Promise<Response>;

// `fetch` follows a redirect with every header but its own few, so it is followed here
async function followed(send: Send, input: string | URL | Request, init: GuardedInit) {
  const { credentialHeaders = [], body: given, ...rest } = init;
  const request = input instanceof Request ? input : null;
  let url = request ? request.url : String(input);
  let method = (rest.method ?? request?.method ?? 'GET').toUpperCase();
  // a `Request`'s body is streamed as handed (the git relay's pack), never read into memory
  let body = given ?? request?.body ?? undefined;
  // handed on as the caller wrote them until a redirect has to drop one
  let headers = rest.headers ?? request?.headers;
  const signal = rest.signal ?? request?.signal ?? null;
  for (let hops = 0; ; hops += 1) {
    const res = await send(url, {
      ...rest,
      method,
      ...(headers === undefined ? {} : { headers }),
      signal,
      redirect: 'manual',
      ...(body === undefined ? {} : { body }),
      ...(body instanceof ReadableStream ? { duplex: 'half' } : {}),
    } as RequestInit);
    const location = res.headers.get('location');
    if (!REDIRECT_STATUSES.has(res.status) || location === null) return res;
    await res.body?.cancel();
    if (hops === MAX_REDIRECTS) {
      throw refused(`${new URL(url).host} redirected more than ${MAX_REDIRECTS} times`);
    }
    const next = new URL(location, url);
    if (next.protocol !== 'https:' && next.protocol !== 'http:') {
      throw refused(`${next.protocol} is not http(s); only an http(s) address is called`);
    }
    const kept = new Headers(headers);
    if (next.origin !== new URL(url).origin) {
      for (const name of [...CREDENTIAL_HEADERS, ...credentialHeaders]) kept.delete(name);
    }
    headers = kept;
    const toGet =
      (res.status === 303 && method !== 'HEAD') || (res.status < 303 && method === 'POST');
    if (toGet) {
      method = 'GET';
      body = undefined;
      for (const name of ['content-type', 'content-length', 'content-encoding']) {
        kept.delete(name);
      }
    } else if (body instanceof ReadableStream) {
      throw refused(`${next.host} asks for a streamed body again, which cannot be resent`);
    }
    url = next.href;
  }
}

// an address literal is never looked up, so the connector judges it itself (`literalRefusal`)
export function guardedFetchWith(rule: EgressRule = {}): GuardedFetch {
  let dispatcher: Agent | undefined;
  const open = (): Agent => {
    const connect = buildConnector({ lookup: publicLookup(rule) });
    return new Agent({
      connect: (options, callback) => {
        const refusal = literalRefusal(options.hostname, rule);
        if (refusal) callback(refusal, null);
        else connect(options, callback);
      },
    });
  };
  const send: Send = (url, init) => fetch(url, { ...init, dispatcher } as unknown as RequestInit);
  return async (input, init) => {
    dispatcher ??= open();
    try {
      if ((init?.redirect ?? 'follow') === 'follow') return await followed(send, input, init ?? {});
      return await fetch(input, { ...init, dispatcher } as unknown as RequestInit);
    } catch (err) {
      const cause = (err as { cause?: unknown }).cause;
      if ((cause as { code?: unknown } | undefined)?.code === 'PUBLIC_EGRESS_REFUSED') throw cause;
      throw err;
    }
  };
}

export const guardedFetch: GuardedFetch = guardedFetchWith();
