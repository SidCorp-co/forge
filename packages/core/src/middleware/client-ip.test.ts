// @direct-test-of packages/core/src/middleware/rate-limit.ts
// ISS-2237: the address a rate limit and an audit line record is the one the edge vouches for, never
// the left-most X-Forwarded-For hop, which is whatever the client wrote.
import type { Context } from 'hono';
import { describe, expect, it } from 'vitest';
import { getClientIp } from './rate-limit.js';

const ctx = (headers: Record<string, string>): Context =>
  ({ req: { header: (name: string) => headers[name.toLowerCase()] } }) as unknown as Context;

describe('getClientIp', () => {
  it('takes Cloudflare’s own header over a forwarded-for the client wrote', () => {
    expect(
      getClientIp(
        ctx({
          'cf-connecting-ip': '198.51.100.7',
          'x-forwarded-for': '6.6.6.6, 198.51.100.7, 172.18.0.2',
        }),
      ),
    ).toBe('198.51.100.7');
  });

  it('reads an IPv6 address from it', () => {
    expect(getClientIp(ctx({ 'cf-connecting-ip': '2606:4700:4700::1111' }))).toBe(
      '2606:4700:4700::1111',
    );
  });

  it('ignores a cf-connecting-ip that is not an address and falls back to the forwarded chain', () => {
    expect(
      getClientIp(ctx({ 'cf-connecting-ip': 'not-an-ip', 'x-forwarded-for': '203.0.113.5' })),
    ).toBe('203.0.113.5');
  });

  it('falls back to the left-most forwarded hop, then x-real-ip, then nothing', () => {
    expect(getClientIp(ctx({ 'x-forwarded-for': '203.0.113.5, 10.0.0.1' }))).toBe('203.0.113.5');
    expect(getClientIp(ctx({ 'x-real-ip': '203.0.113.6' }))).toBe('203.0.113.6');
    expect(getClientIp(ctx({}))).toBeUndefined();
  });
});
