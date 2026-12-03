import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { oidcProvider } from '../../integrations/identity/index.js';
import { ProviderRefusal } from '../../integrations/identity/oidc.js';
import { handleCallback } from './handler.js';
import { signState } from './state.js';

vi.mock('./providers.js', () => ({
  getCallbackUrl: () => 'http://localhost/api/oauth/oidc/callback',
  getProvider: () => ({
    id: 'oidc',
    label: 'SSO',
    clientId: 'cli_x',
    clientSecret: 's',
    scopes: ['openid'],
    issuerUrl: 'http://127.0.0.1:1/x',
  }),
}));

afterEach(() => vi.restoreAllMocks());

async function callback(finishError: unknown) {
  vi.spyOn(oidcProvider, 'finish').mockRejectedValue(finishError);
  const app = new Hono();
  app.get('/cb', (c) => handleCallback(c, 'oidc', { code: 'c', state: 'st' }));
  const cookie = await signState({ p: 'oidc', s: 'st', n: 'n', v: 'v', r: '/projects' });
  return app.request('/cb?code=c&state=st', { headers: { cookie: `forge_oauth_state=${cookie}` } });
}

describe('a token-endpoint refusal at the callback', () => {
  it.each(['invalid_client', 'invalid_grant'])('%s redirects to /login naming it', async (code) => {
    const res = await callback(new ProviderRefusal(code, 'oidc'));
    expect(res.status).toBe(302);
    const loc = new URL(res.headers.get('location') ?? '');
    expect(loc.pathname).toBe('/login');
    expect(loc.searchParams.get('oauth_error')).toBe('provider_error');
    expect(loc.searchParams.get('oauth_error_code')).toBe(code);
  });

  it('a failure that is not a provider refusal still surfaces', async () => {
    const res = await callback(new Error('boom'));
    expect(res.status).toBe(500);
  });
});
