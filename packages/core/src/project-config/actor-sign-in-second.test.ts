import { describe, expect, it } from 'vitest';
import { signInBody } from '../integrations/deploy/sign-in-probe.js';
import { totpAt } from '../integrations/deploy/sign-in-second.js';
import { parseActorSecret } from './actor-sign-in.js';

describe('a sign-in asking for a one-time code and a CSRF token (ISS-2402 c14)', () => {
  const SEED = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  const base = { email: 'judge@example.test', password: 'pw', loginRoute: '/api/login' };
  const parse = (extra: Record<string, unknown>) =>
    parseActorSecret(JSON.stringify({ ...base, ...extra }));

  it('makes the RFC 6238 code and sends it in the field the secret names', () => {
    const seed = Buffer.from('12345678901234567890');
    expect([totpAt(seed, 59), totpAt(seed, 1_111_111_109)]).toEqual(['287082', '081804']);
    const parsed = parse({ totpSeed: SEED, totpField: 'code' });
    expect('secret' in parsed && signInBody(parsed.secret, 59_000)).toMatchObject({
      code: '287082',
    });
  });

  it('refuses a half-declared one, never saying the seed', () => {
    for (const bad of [{ totpSeed: SEED }, { totpField: 'code' }, { csrf: { route: '//x' } }]) {
      const parsed = parse(bad);
      expect(JSON.stringify(parsed)).not.toContain(SEED);
      expect(parsed).toHaveProperty('why');
    }
  });

  it('takes a CSRF token the sign-in answers, named by header and pointer (c17)', () => {
    const parsed = parse({ csrf: { header: 'X-CSRF-Token', tokenPath: '/data/csrfToken' } });
    expect('secret' in parsed && parsed.secret.answered).toEqual({
      header: 'X-CSRF-Token',
      tokenPath: '/data/csrfToken',
    });
    expect(parse({ csrf: { header: 'X-CSRF-Token', tokenPath: 'no-pointer' } })).toHaveProperty(
      'why',
    );
  });
});
