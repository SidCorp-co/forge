// @direct-test-of packages/core/src/auth/oauth/handler.ts

import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { Hono } from 'hono';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { db } from '../../src/db/client.js';
import { oauthAccounts, users } from '../../src/db/schema.js';
import { type OAuthIdentity, oidcProvider } from '../../src/integrations/identity/index.js';
import { closeWorld, testEnv } from '../helpers/ecosystem-world.js';
import { createTestUser } from '../helpers/factories.js';

vi.mock('../../src/auth/oauth/providers.js', async (original) => ({
  ...(await original<typeof import('../../src/auth/oauth/providers.js')>()),
  getProvider: () => ({
    id: 'oidc',
    label: 'SSO',
    clientId: 'cli_x',
    clientSecret: 's',
    scopes: ['openid'],
    issuerUrl: 'http://127.0.0.1:1/x',
  }),
}));

let app: Hono;

beforeAll(async () => {
  testEnv();
  ({ app } = (await import('../../src/index.js')) as unknown as { app: Hono });
}, 120_000);

afterEach(() => vi.restoreAllMocks());
afterAll(async () => {
  await closeWorld();
});

async function signIn(identity: OAuthIdentity) {
  vi.spyOn(oidcProvider, 'finish').mockResolvedValue(identity);
  const { signState } = await import('../../src/auth/oauth/state.js');
  const state = await signState({ p: 'oidc', s: 'st', n: 'n', v: 'v', r: '/projects' });
  const res = await app.request('/api/auth/oauth/oidc/callback?code=c&state=st', {
    headers: { cookie: `forge_oauth_state=${state}` },
  });
  expect(res.status).toBe(302);
  const session = res.headers.getSetCookie().find((c) => /^[^=]*forge_auth=[^;]/.test(c));
  return {
    location: res.headers.get('location') ?? '',
    cookie: session?.split(';')[0] ?? null,
  };
}

async function openPage(cookie: string | null) {
  if (!cookie) throw new Error('the callback set no session');
  const res = await app.request('/api/projects', { headers: { cookie } });
  const body = (await res.json()) as { code?: string };
  return res.status === 200 ? 200 : body.code;
}

async function verifiedAt(userId: string): Promise<Date | null> {
  const [row] = await db
    .select({ at: users.emailVerifiedAt })
    .from(users)
    .where(eq(users.id, userId));
  if (!row) throw new Error(`no user ${userId}`);
  return row.at;
}

const linksOf = (userId: string) =>
  db.select().from(oauthAccounts).where(eq(oauthAccounts.userId, userId));

async function person(opts: { linked: boolean; verified?: boolean }) {
  const user = await createTestUser({ verified: opts.verified ?? false });
  const sub = `sub-${randomUUID()}`;
  if (opts.linked) {
    await db.insert(oauthAccounts).values({
      userId: user.id,
      provider: 'oidc',
      providerAccountId: sub,
      email: user.email,
    });
  }
  return { ...user, sub };
}

describe.each([
  { path: 'an account already linked', linked: true },
  { path: 'an account linked by email on this sign-in', linked: false },
])('$path', ({ linked }) => {
  it('is verified by a provider that vouches for its own email, and every page opens', async () => {
    const p = await person({ linked });
    const { cookie } = await signIn({
      providerAccountId: p.sub,
      email: p.email,
      emailVerified: true,
    });
    expect(await openPage(cookie)).toBe(200);
    expect(await verifiedAt(p.id)).toBeInstanceOf(Date);
    expect(await linksOf(p.id)).toHaveLength(1);
  });

  it('keeps the time it was first verified', async () => {
    const p = await person({ linked, verified: true });
    const first = new Date('2026-01-02T03:04:05Z');
    await db.update(users).set({ emailVerifiedAt: first }).where(eq(users.id, p.id));
    await signIn({ providerAccountId: p.sub, email: p.email, emailVerified: true });
    expect(await verifiedAt(p.id)).toEqual(first);
  });
});

describe('the email a provider vouches for', () => {
  it('matches the email without case', async () => {
    const p = await person({ linked: true });
    await signIn({ providerAccountId: p.sub, email: p.email.toUpperCase(), emailVerified: true });
    expect(await verifiedAt(p.id)).toBeInstanceOf(Date);
  });
});

describe('a sign-in that vouches for nothing verifies nobody', () => {
  it.each([
    { why: 'the provider does not claim the email verified', other: false, emailVerified: false },
    { why: 'the provider vouches for another email', other: true, emailVerified: true },
    { why: 'the provider names no email', other: null, emailVerified: true },
  ])('linked: $why', async ({ other, emailVerified }) => {
    const p = await person({ linked: true });
    const email = other === null ? null : other ? `other-${p.email}` : p.email;
    const { cookie } = await signIn({ providerAccountId: p.sub, email, emailVerified });
    expect(await openPage(cookie)).toBe('EMAIL_NOT_VERIFIED');
    expect(await verifiedAt(p.id)).toBeNull();
  });

  it('not linked: an unvouched email links nothing and opens no session', async () => {
    const p = await person({ linked: false });
    const { location, cookie } = await signIn({
      providerAccountId: p.sub,
      email: p.email,
      emailVerified: false,
    });
    expect(location).toContain('oauth_error=email_unverified');
    expect(cookie).toBeNull();
    expect(await verifiedAt(p.id)).toBeNull();
    expect(await linksOf(p.id)).toHaveLength(0);
  });

  it('not linked: another email opens its own account and leaves this one unverified', async () => {
    const p = await person({ linked: false });
    await signIn({ providerAccountId: p.sub, email: `other-${p.email}`, emailVerified: true });
    expect(await verifiedAt(p.id)).toBeNull();
    expect(await linksOf(p.id)).toHaveLength(0);
  });
});
