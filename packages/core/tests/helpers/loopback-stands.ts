// Every chat, product and Prometheus stand an integration test runs serves on loopback, which the
// write door refuses by name and the dial refuses by address (ISS-2237). Under this setup file a
// loopback host is public for the contract's refusal and for `publicFetch`'s judge, so the stands
// are reachable; the rule itself is proven by the unit tests (`public-urls.test.ts`,
// `public-egress.test.ts`), which do not run under this config.

import { vi } from 'vitest';

const isStand = (host: string): boolean => /^(127\.0\.0\.1|localhost)$/i.test(host);

vi.mock('@forge/contracts/public-url', async (importOriginal) => {
  const real = await importOriginal<typeof import('@forge/contracts/public-url')>();
  const hostRefusal = (host: string): string | null =>
    isStand(host) ? null : real.publicHostRefusal(host);
  const urlRefusal = (raw: string): string | null => {
    try {
      if (isStand(new URL(raw).hostname)) return null;
    } catch {}
    return real.publicHttpUrlRefusal(raw);
  };
  const hostPortRefusal = (value: string): string | null =>
    isStand(value.trim().replace(/:\d+$/, '')) ? null : real.publicHostPortRefusal(value);
  return {
    ...real,
    publicHostRefusal: hostRefusal,
    publicHttpUrlRefusal: urlRefusal,
    publicHostPortRefusal: hostPortRefusal,
    refusePrivateUrl: real.refusePrivate(urlRefusal),
    refusePrivateHostPort: real.refusePrivate(hostPortRefusal),
  };
});

vi.mock('../../src/lib/public-egress.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/lib/public-egress.js')>();
  const isPublic = (a: string): boolean => a === '127.0.0.1' || real.isPublicAddress(a);
  return {
    ...real,
    publicFetch: (input: string | URL, init: Parameters<typeof real.publicFetch>[1] = {}) =>
      real.publicFetch(input, { isPublic, ...init }),
    guardedFetch: real.guardedFetchWith({ isPublic }),
    literalRefusal: (host: string) => real.literalRefusal(host, { isPublic }),
    publicLookup: () => real.publicLookup({ isPublic }),
  };
});
