import { afterEach, describe, expect, it, vi } from 'vitest';
import { signInAt } from '../integrations/deploy/index.js';
import { parseActorSecret } from './actor-sign-in.js';
import { refusedWhy, withLoginOrigin } from './look-sign-in.js';

function secret(extra: Record<string, unknown> = {}) {
  const parsed = parseActorSecret(
    JSON.stringify({ email: 'a@b.c', password: 'pw', loginRoute: '/api/login', ...extra }),
  );
  if ('why' in parsed) throw new Error(parsed.why);
  return parsed.secret;
}

afterEach(() => vi.unstubAllGlobals());

/** A guard like SidGrowth's: refuses a login whose Origin is not the app's own. */
function guardedApp(trusted: string) {
  const seen: (string | null)[] = [];
  vi.stubGlobal('fetch', async (_u: URL, init: RequestInit) => {
    const origin = new Headers(init.headers).get('origin');
    seen.push(origin);
    return origin === trusted
      ? new Response(JSON.stringify({ token: 't' }), { status: 200 })
      : new Response(JSON.stringify({ code: 'UNTRUSTED_ORIGIN' }), { status: 403 });
  });
  return seen;
}

describe('look sign-in Origin (ISS-1849)', () => {
  it('sends the secret signInOrigin', async () => {
    const seen = guardedApp('https://app.example');
    const s = withLoginOrigin(
      secret({ signInOrigin: 'https://app.example' }),
      'https://other.example/x',
    );
    const r = await signInAt(s, new URL('https://api.example/api/login'));
    expect(seen).toEqual(['https://app.example']);
    expect(r.answer.answer).toBe('signs-in');
  });

  it('falls back to the environment web origin', async () => {
    const seen = guardedApp('https://app.example');
    const s = withLoginOrigin(secret(), 'https://app.example/some/path');
    const r = await signInAt(s, new URL('https://api.example/api/login'));
    expect(seen).toEqual(['https://app.example']);
    expect(r.answer.answer).toBe('signs-in');
  });

  it('sends no Origin where nothing names one, and the refusal says UNTRUSTED_ORIGIN', async () => {
    const seen = guardedApp('https://app.example');
    const r = await signInAt(
      withLoginOrigin(secret(), null),
      new URL('https://api.example/api/login'),
    );
    expect(seen).toEqual([null]);
    if (r.answer.answer !== 'refused') throw new Error('expected refused');
    expect(refusedWhy(r.answer.at, r.answer.says, r.answer.code)).toContain('UNTRUSTED_ORIGIN');
  });
});
