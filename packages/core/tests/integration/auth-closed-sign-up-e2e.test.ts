/**
 * ISS-2070: Forge opens no account to the public and no public door tells a registered email from
 * an unregistered one. An account comes by an invitation's token, an org admin, or an OAuth sign-in.
 *
 * @direct-test-of packages/core/src/auth/register.ts
 * @direct-test-of packages/core/src/auth/login.ts
 */

import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { hashPassword } from '../../src/auth/password.js';
import { db } from '../../src/db/client.js';
import { users } from '../../src/db/schema.js';
import { issueOrgInvitationToken } from '../../src/orgs/invitations.js';
import { type ApiResponse, api } from '../helpers/api.js';
import { createTestUser, seedOrg } from '../helpers/factories.js';

const PASSWORD = 'correct horse battery staple 42';
let ownerId = '';
let orgId = '';

const fresh = () => `new-${randomUUID()}@probe.test`;
const anon = (path: string, body: unknown) =>
  api(null, 'POST', path, body, {
    'x-forwarded-for': `10.1.${randomUUID().slice(0, 3).replace(/\D/g, '1')}.${Math.floor(Math.random() * 250)}`,
  });
const shape = (r: ApiResponse) => ({ status: r.status, body: r.body });
const userRows = async (email: string) =>
  (await db.select({ id: users.id }).from(users).where(eq(users.email, email))).length;

beforeAll(async () => {
  ownerId = (await createTestUser({ verified: true })).id;
  orgId = await seedOrg(ownerId);
});

describe('public register is closed', () => {
  it('refuses an anonymous call by name and creates no user', async () => {
    const email = fresh();
    const res = await anon('/api/auth/register', { email, password: PASSWORD });
    expect(res.status).toBe(403);
    expect(JSON.stringify(res.body)).toContain('REGISTRATION_CLOSED');
    expect(JSON.stringify(res.body)).toContain('invitation');
    expect(await userRows(email)).toBe(0);
  });

  it('answers a taken and a free email with the same status and body', async () => {
    const taken = (await createTestUser({ verified: true })).email;
    const a = await anon('/api/auth/register', { email: taken, password: PASSWORD });
    const b = await anon('/api/auth/register', { email: fresh(), password: PASSWORD });
    expect(shape(a)).toEqual(shape(b));
  });

  it('refuses a token that is not an invitation, and one for another email, the same way', async () => {
    const invited = fresh();
    const { token } = await issueOrgInvitationToken({
      orgId,
      inviterId: ownerId,
      email: invited,
      role: 'member',
    });
    const bad = await anon('/api/auth/register', {
      email: fresh(),
      password: PASSWORD,
      invitationToken: 'nope',
    });
    const other = await anon('/api/auth/register', {
      email: fresh(),
      password: PASSWORD,
      invitationToken: token,
    });
    expect(shape(bad)).toEqual(
      shape(await anon('/api/auth/register', { email: fresh(), password: PASSWORD })),
    );
    expect(shape(other)).toEqual(shape(bad));
  });

  it('opens an account for the address an invitation names, and that person signs in and accepts', async () => {
    const invited = fresh();
    const { token } = await issueOrgInvitationToken({
      orgId,
      inviterId: ownerId,
      email: invited,
      role: 'member',
    });
    const made = await anon('/api/auth/register', {
      email: invited,
      password: PASSWORD,
      invitationToken: token,
    });
    expect(made.status).toBe(201);
    expect(await userRows(invited)).toBe(1);
    const login = await anon('/api/auth/local', { email: invited, password: PASSWORD });
    expect(login.status).toBe(200);
    const accepted = await api(
      login.body.token as string,
      'POST',
      `/api/org-invitations/${token}/accept`,
    );
    expect(accepted.status).toBeLessThan(300);
  });
});

describe('login answers a registered and an unregistered email alike', () => {
  it('a wrong password and an unknown email are one answer', async () => {
    const who = await createTestUser({ verified: true });
    await db
      .update(users)
      .set({ passwordHash: await hashPassword(PASSWORD) })
      .where(eq(users.id, who.id));
    const wrong = await anon('/api/auth/local', {
      email: who.email,
      password: 'not the password 1',
    });
    const unknown = await anon('/api/auth/local', {
      email: fresh(),
      password: 'not the password 1',
    });
    expect(wrong.status).toBe(401);
    expect(shape(wrong)).toEqual(shape(unknown));
  });

  it('an account with no local password answers as an unknown email does', async () => {
    const who = await createTestUser({ verified: true });
    await db.execute(sql`UPDATE users SET password_hash = NULL WHERE id = ${who.id}`);
    const oauthOnly = await anon('/api/auth/local', { email: who.email, password: PASSWORD });
    const unknown = await anon('/api/auth/local', { email: fresh(), password: PASSWORD });
    expect(shape(oauthOnly)).toEqual(shape(unknown));
  });
});
