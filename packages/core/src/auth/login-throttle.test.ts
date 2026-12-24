// @direct-test-of ./login.ts
// ISS-2237: the sign-in bucket per address is keyed by a header a client can write, so it alone
// leaves an account's password open to unbounded guessing; each account also has its own bucket.
import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  consume: vi.fn(),
  userByEmail: vi.fn(),
  verify: vi.fn(),
}));
vi.mock('../middleware/rate-limit.js', () => ({
  rateLimit: () => async (_c: unknown, next: () => Promise<void>) => next(),
  consumeRateLimit: mocks.consume,
}));
vi.mock('./read.js', () => ({ userByEmail: mocks.userByEmail }));
vi.mock('./password.js', () => ({
  getDummyPasswordHash: async () => 'dummy',
  verifyPassword: mocks.verify,
}));

import { errorHandler } from '../middleware/error.js';
import { loginRoutes } from './login.js';

const app = new Hono();
app.route('/api/auth', loginRoutes);
app.onError(errorHandler as never);

const signIn = (email: string) =>
  app.request('/api/auth/local', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9' },
    body: JSON.stringify({ email, password: 'whatever-it-is' }),
  });

beforeEach(() => {
  mocks.consume.mockReset();
  mocks.userByEmail.mockReset();
  mocks.verify.mockReset();
  mocks.userByEmail.mockResolvedValue(undefined);
});

describe('POST /api/auth/local per-account bucket', () => {
  it('spends a point on the account named, whatever address the request claims', async () => {
    mocks.consume.mockResolvedValue({ allowed: true, remaining: 19, resetMs: 1000 });
    await signIn('Victim@Example.com');
    expect(mocks.consume).toHaveBeenCalledTimes(1);
    expect(mocks.consume.mock.calls[0]?.[0]).toBe('authLocalAccount:victim@example.com');
  });

  it('answers 429 RATE_LIMITED before the password is looked at once the account bucket is spent', async () => {
    mocks.consume.mockResolvedValue({ allowed: false, remaining: 0, resetMs: 61_000 });
    const res = await signIn('victim@example.com');
    expect(res.status).toBe(429);
    expect(await res.text()).toContain('RATE_LIMITED');
    expect(res.headers.get('retry-after')).toBe('61');
    expect(mocks.userByEmail).not.toHaveBeenCalled();
    expect(mocks.verify).not.toHaveBeenCalled();
  });

  it('keeps answering a wrong password 401 while the bucket holds', async () => {
    mocks.consume.mockResolvedValue({ allowed: true, remaining: 3, resetMs: 1000 });
    const res = await signIn('nobody@example.com');
    expect(res.status).toBe(401);
  });
});
