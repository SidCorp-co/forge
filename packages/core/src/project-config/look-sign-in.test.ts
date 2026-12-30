import { afterEach, describe, expect, it, vi } from 'vitest';
import { signInAt } from '../integrations/deploy/index.js';
import { parseActorSecret } from './actor-sign-in.js';
import { refusedWhy, unsignedWhy, withLoginOrigin } from './look-sign-in.js';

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

// ISS-1718: a 401 or 403 against a secret naming no signInOrigin points at the key and the call.
describe('the signInOrigin hint (ISS-1718)', () => {
  const URL_ = new URL('https://api.example/api/login');
  const answerWith = (status: number) => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ code: 'NOPE' }), { status }));
    return signInAt(secret(), URL_);
  };

  it.each([401, 403])('names the key and the call on %i, and no value', async (status) => {
    const r = await answerWith(status);
    expect(r.answer).toMatchObject({ answer: 'refused', status });
    const look = unsignedWhy(r.answer, undefined);
    expect(look).toContain('`signInOrigin`');
    expect(look).toContain('PATCH /api/projects/<id>/variables/secrets/<scope>/<name>');
    expect(look).toContain(
      "made by the project's master on a test-scope secret, else by a project admin",
    );
    expect(look).not.toContain('pw');
    // the probe path the secret door's refusal carries says it too
    if (r.answer.answer !== 'refused') throw new Error('expected refused');
    expect(r.answer.says).toContain('`signInOrigin`');
  });

  it('is silent where the secret names a signInOrigin', async () => {
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 403 }));
    const r = await signInAt(secret({ signInOrigin: 'https://app.example' }), URL_);
    expect(unsignedWhy(r.answer, 'https://app.example')).not.toContain('PATCH');
    if (r.answer.answer !== 'refused') throw new Error('expected refused');
    expect(r.answer.says).not.toContain('signInOrigin');
  });

  it.each([400, 404, 422, 500, 429])('is silent on %i', async (status) => {
    const r = await answerWith(status);
    expect(unsignedWhy(r.answer, undefined)).not.toContain('signInOrigin');
    if (r.answer.answer === 'signs-in') throw new Error('expected no session');
    expect(r.answer.says).not.toContain('signInOrigin');
  });
});
