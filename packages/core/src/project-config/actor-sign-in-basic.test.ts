// @direct-test-of packages/core/src/project-config/actor-sign-in.ts
// @direct-test-of packages/core/src/integrations/deploy/sign-in-probe.ts
// @direct-test-of packages/core/src/project-config/secret-merge-set.ts
// ISS-2413 c7 (FB-1914): Orvio signs in with email:password as HTTP Basic on POST /account/login, never in
// a body. A secret declaring `loginAuth: "basic"` is read, probed and merged the way judge-login signs in
// with it; a stand-in answers here, never Orvio.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { trySignIn } from '../integrations/deploy/sign-in-probe.js';
import { parseActorSecret } from './actor-sign-in.js';
import { mergeSetRefusals } from './secret-merge-set.js';

const URL_AT = 'https://orvio.example.test/account/login';
const EMAIL = 'shop-owner@orvio.example.test';
const PASSWORD = 'Sh0p-0wner-basic-2413';
const ORVIO_PROD = { loginRoute: URL_AT, email: EMAIL, password: PASSWORD, loginAuth: 'basic' };

/** The stand-in: the right Basic credentials and no body sign in; a credential in a body is refused. */
function orvioDouble(): { headers: Record<string, string>; body: unknown }[] {
  const seen: { headers: Record<string, string>; body: unknown }[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    seen.push({ headers, body: init?.body });
    if (init?.body !== undefined) return Response.json({ code: 'CREDENTIALS_IN_BODY' }, { status: 400 });
    const basic = `Basic ${Buffer.from(`${EMAIL}:${PASSWORD}`).toString('base64')}`;
    if (headers.authorization !== basic) return Response.json({ code: 'BASIC_REQUIRED' }, { status: 401 });
    return Response.json({ token: 'orvio-session-2413' });
  });
  return seen;
}

afterEach(() => vi.restoreAllMocks());

describe('a sign-in sent as HTTP Basic (ISS-2413 c7)', () => {
  it("signs in with orvio's prod profile's secret as a header, sending no body", async () => {
    const seen = orvioDouble();
    const parsed = parseActorSecret(JSON.stringify(ORVIO_PROD));
    if ('why' in parsed) throw new Error(parsed.why);
    expect(await trySignIn(parsed.secret, new URL(URL_AT))).toEqual({
      answer: 'signs-in',
      at: URL_AT,
      status: 200,
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.body).toBeUndefined();
    expect(seen[0]?.headers['content-type']).toBeUndefined();
  });

  it('refuses a shape it cannot send as a header, by name, never saying a value', () => {
    for (const extra of [
      { loginAuth: 'digest' },
      { loginBody: { email: '$account', password: '$password' } },
      { totpSeed: 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', totpField: 'code' },
    ]) {
      const parsed = parseActorSecret(JSON.stringify({ ...ORVIO_PROD, ...extra }));
      expect(parsed, JSON.stringify(extra)).toHaveProperty('why');
      expect(JSON.stringify(parsed)).toContain('`loginAuth`');
      expect(JSON.stringify(parsed)).not.toContain(PASSWORD);
    }
  });

  it('is a key a merge sets on a stored secret, so nobody retypes the password to add it', () => {
    expect(mergeSetRefusals({ loginAuth: 'basic' })).toEqual([]);
    expect(mergeSetRefusals({ loginAuth: 'bearer' }).map((r) => r.code)).toEqual([
      'SECRET_LOGIN_AUTH_INVALID',
    ]);
  });
});
