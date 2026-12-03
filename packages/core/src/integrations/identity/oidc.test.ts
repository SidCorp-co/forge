import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SignJWT } from 'jose';
import { afterEach, describe, expect, it } from 'vitest';
import { oidcProvider, ProviderRefusal } from './oidc.js';
import type { ProviderConfig } from './types.js';

const CLIENT_ID = 'cli_test';
const CLIENT_SECRET = 'test-secret-not-real';
const KEY = new TextEncoder().encode('0123456789abcdef0123456789abcdef');

interface Issuer {
  url: string;
  server: Server;
  tokenAuth: string[];
}

/** A fake issuer: serves discovery with the given methods and a token endpoint that accepts only `accepts`. */
async function fakeIssuer(
  offered: string[] | undefined,
  accepts: 'basic' | 'post',
  tag: string,
  refuse?: string,
): Promise<Issuer> {
  const seen: string[] = [];
  let nonce = '';
  let base = '';
  const server = createServer((req, res) => {
    const send = (code: number, body: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.url?.endsWith('/.well-known/openid-configuration')) {
      send(200, {
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        jwks_uri: `${base}/jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['HS256'],
        ...(offered ? { token_endpoint_auth_methods_supported: offered } : {}),
      });
      return;
    }
    if (req.url?.endsWith('/token')) {
      void readBody(req).then(async (form) => {
        // Raw, unescaped credentials, as an issuer that does not URL-decode Basic reads them.
        const basic =
          req.headers.authorization ===
          `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64')}`;
        if (refuse) {
          send(refuse === 'invalid_client' ? 401 : 400, { error: refuse });
          return;
        }
        const post = new URLSearchParams(form).get('client_secret') === CLIENT_SECRET;
        seen.push(basic ? 'basic' : post ? 'post' : 'none');
        if ((accepts === 'basic' && !basic) || (accepts === 'post' && !post)) {
          send(401, { error: 'invalid_client' });
          return;
        }
        const idToken = await new SignJWT({ nonce, email: 'a@b.co', email_verified: true })
          .setProtectedHeader({ alg: 'HS256' })
          .setIssuer(base)
          .setSubject('sub-1')
          .setAudience(CLIENT_ID)
          .setIssuedAt()
          .setExpirationTime('5m')
          .sign(KEY);
        send(200, { access_token: 'at', token_type: 'bearer', id_token: idToken });
      });
      return;
    }
    send(404, {});
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/${tag}`;
  const issuer: Issuer = { url: base, server, tokenAuth: seen };
  // Echo the nonce the login minted so the id_token passes its nonce check.
  Object.defineProperty(issuer, 'setNonce', {
    value: (n: string) => {
      nonce = n;
    },
  });
  return issuer;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
    });
    req.on('end', () => resolve(data));
  });
}

const open: Server[] = [];
afterEach(() => {
  for (const s of open.splice(0)) s.close();
});

async function signIn(issuer: Issuer, id: string) {
  const cfg: ProviderConfig = {
    id: id as ProviderConfig['id'],
    label: 'SSO',
    clientId: CLIENT_ID,
    clientSecret: CLIENT_SECRET,
    scopes: ['openid', 'email'],
    issuerUrl: issuer.url,
  };
  const started = await oidcProvider.start(cfg, 'http://localhost/cb');
  (issuer as unknown as { setNonce(n: string): void }).setNonce(started.checks.nonce);
  const cb = new URL('http://localhost/cb');
  cb.searchParams.set('code', 'c');
  cb.searchParams.set('state', started.checks.state);
  cb.searchParams.set('iss', issuer.url);
  return oidcProvider.finish(cfg, { callbackUrl: cb, checks: started.checks });
}

describe('oidc token endpoint client authentication', () => {
  it('uses client_secret_basic against an issuer that offers only basic', async () => {
    const i = await fakeIssuer(['client_secret_basic', 'none'], 'basic', 'basic-only');
    open.push(i.server);
    const id = await signIn(i, 'oidc-basic-only');
    expect(id.providerAccountId).toBe('sub-1');
    expect(id.emailVerified).toBe(true);
    expect(i.tokenAuth).toEqual(['basic']);
  });

  it('uses basic when discovery lists no methods (the OIDC default)', async () => {
    const i = await fakeIssuer(undefined, 'basic', 'absent');
    open.push(i.server);
    await signIn(i, 'oidc-absent');
    expect(i.tokenAuth).toEqual(['basic']);
  });

  it('prefers basic when both are offered', async () => {
    const i = await fakeIssuer(['client_secret_post', 'client_secret_basic'], 'basic', 'both');
    open.push(i.server);
    await signIn(i, 'oidc-both');
    expect(i.tokenAuth).toEqual(['basic']);
  });

  it('uses client_secret_post only when basic is not offered', async () => {
    const i = await fakeIssuer(['client_secret_post'], 'post', 'post-only');
    open.push(i.server);
    await signIn(i, 'oidc-post-only');
    expect(i.tokenAuth).toEqual(['post']);
  });

  it('refuses by name an issuer offering neither, naming provider and offered methods', async () => {
    const i = await fakeIssuer(['private_key_jwt', 'none'], 'basic', 'neither');
    open.push(i.server);
    await expect(signIn(i, 'oidc-neither')).rejects.toThrow(
      /oidc-neither.*\[private_key_jwt, none\].*client_secret_basic or client_secret_post/s,
    );
  });

  it('sends the client id unescaped: an underscore is not %5F in the Basic header', async () => {
    const i = await fakeIssuer(['client_secret_basic'], 'basic', 'underscore');
    open.push(i.server);
    await signIn(i, 'oidc-underscore');
    expect(i.tokenAuth).toEqual(['basic']);
  });

  it.each(['invalid_client', 'invalid_grant'])(
    'a token-endpoint %s refusal is a named ProviderRefusal, not a bare failure',
    async (code) => {
      const i = await fakeIssuer(['client_secret_basic'], 'basic', `refuse-${code}`, code);
      open.push(i.server);
      const err = await signIn(i, `oidc-refuse-${code}`).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ProviderRefusal);
      expect((err as ProviderRefusal).code).toBe(code);
    },
  );
});
