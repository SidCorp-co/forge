import { createHash } from 'node:crypto';
import { importPKCS8, SignJWT } from 'jose';
import { GoogleAuthError, type ServiceAccountKey } from './types.js';

/** The only token endpoint a key may name; the signed assertion is posted here and nowhere else. */
const DEFAULT_TOKEN_URI = 'https://oauth2.googleapis.com/token';
const MINT_TIMEOUT_MS = 10_000;
const ASSERTION_LIFETIME_S = 3600;
/** A cached token is reused until it is this close to expiry. */
const REUSE_MARGIN_MS = 60_000;

const KEY_SHAPE_REFUSAL =
  'the stored Google credential is not a service-account key file — expected JSON with "type":"service_account", "client_email" and "private_key". Re-enter the key file Google issued, unchanged.';

const FOREIGN_TOKEN_URI_REFUSAL = `the key file's "token_uri" is not Google's. A service-account key issued by Google carries "${DEFAULT_TOKEN_URI}"; anything else would send a signed assertion somewhere Forge will not go. Re-download the key from the Google Cloud console.`;

/**
 * Read the stored key file. Refuses by name rather than returning a half-built
 * key: a credential that cannot be parsed is an operator's to replace, and the
 * message is the only thing that says so.
 */
export function parseServiceAccountKey(json: string): ServiceAccountKey {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new GoogleAuthError(400, 'rejected', KEY_SHAPE_REFUSAL);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new GoogleAuthError(400, 'rejected', KEY_SHAPE_REFUSAL);
  }
  const key = parsed as Record<string, unknown>;
  if (
    key.type !== 'service_account' ||
    typeof key.client_email !== 'string' ||
    key.client_email.length === 0 ||
    typeof key.private_key !== 'string' ||
    !key.private_key.includes('PRIVATE KEY')
  ) {
    throw new GoogleAuthError(400, 'rejected', KEY_SHAPE_REFUSAL);
  }
  if (key.token_uri !== undefined && key.token_uri !== DEFAULT_TOKEN_URI) {
    throw new GoogleAuthError(400, 'rejected', FOREIGN_TOKEN_URI_REFUSAL);
  }
  return key as unknown as ServiceAccountKey;
}

export interface GoogleAccessToken {
  token: string;
  expiresAt: number;
}

function credentialFingerprint(serviceAccountJson: string): string {
  return createHash('sha256').update(serviceAccountJson).digest('hex').slice(0, 16);
}

/** One token per connection, scope and key, held until it nears expiry. */
const tokens = new Map<string, GoogleAccessToken>();

export interface MintArgs {
  /** Cache key half. One connection's token is never reused for another. */
  connectionId: string;
  serviceAccountJson: string;
  scope: string;
  /** Skip the cache and exchange a fresh assertion: test-connection tests the key stored NOW. */
  forceMint?: boolean;
  fetchImpl?: typeof fetch;
}

/** The signed assertion Google exchanges for an access token (RFC 7523), signed with the key's own RS256 key. */
async function signedAssertion(key: ServiceAccountKey, scope: string): Promise<string> {
  let privateKey: Awaited<ReturnType<typeof importPKCS8>>;
  try {
    privateKey = await importPKCS8(key.private_key, 'RS256');
  } catch {
    // signing failed before anything was sent: the key itself does not parse
    throw new GoogleAuthError(400, 'rejected', KEY_SHAPE_REFUSAL);
  }
  return new SignJWT({ scope })
    .setProtectedHeader({
      alg: 'RS256',
      typ: 'JWT',
      ...(key.private_key_id ? { kid: key.private_key_id } : {}),
    })
    .setIssuer(key.client_email)
    .setSubject(key.client_email)
    .setAudience(DEFAULT_TOKEN_URI)
    .setIssuedAt()
    .setExpirationTime(`${ASSERTION_LIFETIME_S}s`)
    .sign(privateKey);
}

/**
 * Mint (or reuse) an access token for one connection at one scope. A 400, 401 or 403 from Google's
 * token endpoint is `rejected` (the key was revoked or is not the one Google issued); anything else,
 * Google being down included, is `transport`.
 */
export async function googleAccessToken(args: MintArgs): Promise<GoogleAccessToken> {
  const cacheKey = `${args.connectionId}|${args.scope}|${credentialFingerprint(args.serviceAccountJson)}`;
  const held = args.forceMint ? undefined : tokens.get(cacheKey);
  if (held && held.expiresAt - REUSE_MARGIN_MS > Date.now()) return held;

  const key = parseServiceAccountKey(args.serviceAccountJson);
  const assertion = await signedAssertion(key, args.scope);
  const doFetch = args.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await doFetch(DEFAULT_TOKEN_URI, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion,
      }),
      signal: AbortSignal.timeout(MINT_TIMEOUT_MS),
    });
  } catch (err) {
    throw new GoogleAuthError(
      0,
      'transport',
      `could not reach Google's token endpoint: ${err instanceof Error ? err.message : 'unknown error'}`,
    );
  }
  if (res.status === 400 || res.status === 401 || res.status === 403) {
    throw new GoogleAuthError(
      res.status,
      'rejected',
      'Google refused the service-account credential — the key was revoked, the account was deleted, or the key file is not the one Google issued. Re-enter the key file from the Google Cloud console.',
    );
  }
  if (!res.ok) {
    throw new GoogleAuthError(
      res.status,
      'transport',
      `Google's token endpoint answered HTTP ${res.status}`,
    );
  }
  const body = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    expires_in?: number;
  };
  if (!body.access_token)
    throw new GoogleAuthError(200, 'transport', 'Google returned no access_token');
  const minted = {
    token: body.access_token,
    expiresAt: Date.now() + (body.expires_in ?? ASSERTION_LIFETIME_S) * 1000,
  };
  tokens.set(cacheKey, minted);
  return minted;
}
