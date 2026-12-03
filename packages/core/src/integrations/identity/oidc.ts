import * as client from 'openid-client';
import { env } from '../../lib/env.js';
import type {
  LoginFinish,
  LoginStart,
  OAuthIdentity,
  OAuthProvider,
  ProviderConfig,
} from './types.js';

const DISCOVERY_TTL_MS = 60 * 60 * 1000;

const configs = new Map<string, { config: Promise<client.Configuration>; fetchedAt: number }>();

/** A plain-http issuer is a local one; anywhere else openid-client's HTTPS-only rule stands. */
function insecureAllowed(issuer: URL): boolean {
  return issuer.protocol === 'http:' && (env.NODE_ENV === 'development' || env.NODE_ENV === 'test');
}

/** A provider's token-endpoint refusal (`invalid_client`, `invalid_grant`, ...), named by its error code. */
export function providerRefusal(code: string, provider: string, description?: string): Error {
  return Object.assign(
    new Error(
      `oidc: provider ${provider} refused the token request: ${code}${description ? ` (${description})` : ''}`,
    ),
    { oidcRefusalCode: code },
  );
}

/** The provider error code a failure carries, or null where it is not a provider's refusal. */
export function providerRefusalCode(err: unknown): string | null {
  const code = (err as { oidcRefusalCode?: unknown } | null)?.oidcRefusalCode;
  return typeof code === 'string' ? code : null;
}

/** application/x-www-form-urlencoded encoding of one value: A-Za-z0-9 * - . _ stay as they are. */
function formEncode(value: string): string {
  return encodeURIComponent(value)
    .replace(/[!'()~]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%20/g, '+');
}

/**
 * client_secret_basic as RFC 6749 section 2.3.1 words it. The library's ClientSecretBasic also
 * escapes `_` (as %5F), which an issuer that does not URL-decode Basic credentials never finds.
 */
function basicAuth(secret: string): client.ClientAuth {
  return (_as, metadata, _body, headers) => {
    const pair = `${formEncode(metadata.client_id)}:${formEncode(secret)}`;
    headers.set('authorization', `Basic ${Buffer.from(pair).toString('base64')}`);
  };
}

/**
 * The token endpoint's client authentication, read from discovery: basic when offered or when the
 * issuer lists nothing (the OIDC default), else post; an issuer offering neither is refused by name.
 */
function clientAuthFor(cfg: ProviderConfig, offered: string[] | undefined): client.ClientAuth {
  if (!offered || offered.includes('client_secret_basic')) {
    return basicAuth(cfg.clientSecret);
  }
  if (offered.includes('client_secret_post')) return client.ClientSecretPost(cfg.clientSecret);
  throw new Error(
    `oidc: provider ${cfg.id} offers token_endpoint_auth_methods_supported [${offered.join(', ')}]; Forge authenticates with client_secret_basic or client_secret_post`,
  );
}

/** Discovery, held for an hour per provider; a failed discovery is not held. */
function configFor(cfg: ProviderConfig): Promise<client.Configuration> {
  if (!cfg.issuerUrl) {
    return Promise.reject(new Error(`oidc: provider ${cfg.id} has no issuerUrl configured`));
  }
  const key = `${cfg.id}|${cfg.issuerUrl}|${cfg.clientId}`;
  const hit = configs.get(key);
  if (hit && Date.now() - hit.fetchedAt < DISCOVERY_TTL_MS) return hit.config;

  const issuer = new URL(cfg.issuerUrl);
  const options = insecureAllowed(issuer) ? { execute: [client.allowInsecureRequests] } : undefined;
  const config = client
    .discovery(issuer, cfg.clientId, undefined, client.None(), options)
    .then((found) => {
      const metadata = found.serverMetadata();
      const auth = clientAuthFor(cfg, metadata.token_endpoint_auth_methods_supported);
      const configured = new client.Configuration(metadata, cfg.clientId, undefined, auth);
      if (options) client.allowInsecureRequests(configured);
      return configured;
    });
  configs.set(key, { config, fetchedAt: Date.now() });
  config.catch(() => configs.delete(key));
  return config;
}

async function start(cfg: ProviderConfig, redirectUri: string): Promise<LoginStart> {
  const config = await configFor(cfg);
  const checks = {
    state: client.randomState(),
    nonce: client.randomNonce(),
    codeVerifier: client.randomPKCECodeVerifier(),
  };
  const url = client.buildAuthorizationUrl(config, {
    redirect_uri: redirectUri,
    scope: cfg.scopes.join(' '),
    state: checks.state,
    nonce: checks.nonce,
    code_challenge: await client.calculatePKCECodeChallenge(checks.codeVerifier),
    code_challenge_method: 'S256',
    // Keeps Google's account chooser up even for a single account; other providers ignore it.
    prompt: 'select_account',
  });
  return { url: url.href, checks };
}

async function finish(cfg: ProviderConfig, args: LoginFinish): Promise<OAuthIdentity> {
  const config = await configFor(cfg);
  let tokens: Awaited<ReturnType<typeof client.authorizationCodeGrant>>;
  try {
    tokens = await client.authorizationCodeGrant(config, args.callbackUrl, {
      pkceCodeVerifier: args.checks.codeVerifier,
      expectedState: args.checks.state,
      expectedNonce: args.checks.nonce,
      idTokenExpected: true,
    });
  } catch (err) {
    if (err instanceof client.ResponseBodyError) {
      throw providerRefusal(err.error, cfg.id, err.error_description);
    }
    throw err;
  }
  const claims = tokens.claims();
  if (!claims?.sub) throw new Error('oidc: id_token missing sub');

  let email = typeof claims.email === 'string' ? claims.email : null;
  let emailVerified = claims.email_verified === true;

  // Some providers leave email out of the id_token. Userinfo is held to the id_token's subject.
  if ((!email || !emailVerified) && config.serverMetadata().userinfo_endpoint) {
    try {
      const info = await client.fetchUserInfo(config, tokens.access_token, claims.sub);
      const infoEmail = typeof info.email === 'string' ? info.email : null;
      if (!email) email = infoEmail;
      // Userinfo vouches only for the address it names itself.
      if (info.email_verified === true && infoEmail?.toLowerCase() === email?.toLowerCase()) {
        emailVerified = true;
      }
    } catch {
      // Best-effort: the identity stands on the id_token alone.
    }
  }

  return {
    providerAccountId: claims.sub,
    email: email ? email.toLowerCase() : null,
    emailVerified,
  };
}

export const googleProvider: OAuthProvider = { start, finish };
export const oidcProvider: OAuthProvider = { start, finish };
