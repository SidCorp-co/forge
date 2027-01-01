/**
 * One sign-in with a testing profile's actor secret, made by core when the secret is written
 * (ISS-937), so a value that no longer signs in is found at the write and not by a judge's 401.
 *
 * It reads the secret exactly as `forge-runner judge-login` does (ISS-959,
 * `packages/runner/crates/forge-runner/src/cmd/judge_login/session.rs`: `parse_secret`,
 * `sign_in_url`, `sign_in`), so a value that passes here is one judge-login can sign in with:
 * - a JSON object naming `password`; a secret with none (an API key, a token) is the credential
 *   itself and is not probed;
 * - the account under exactly one of `ACCOUNT_FIELDS`, sent under that name (`identifier` is the
 *   Strapi convention, which SidDesk's sign-in reads);
 * - `loginRoute`, `[POST ]<https URL | /path>`: a path signs in at the origin of the judged
 *   deployment that answers it (the service whose longest `routes` prefix claims it, else `url`);
 * - optional, for a sign-in that is no `{<account field>, password}` POST (ISS-1141, epod's GraphQL
 *   mutation): `loginBody`, a JSON object sent as the body, whose string leaves that are exactly
 *   `$account` or `$password` become the account and password; and `tokenPath`, the JSON pointer
 *   the answer's token is read at in place of `TOKEN_PATHS`; and `signInOrigin` (ISS-1576), the
 *   Origin a browser signs in from, sent on the login request for an app that refuses a sign-in
 *   from no approved origin (a web origin that differs from the API host's).
 * - optional, for an app that restores its session from `localStorage` (ISS-1145, epod's admin):
 *   `storage`, a map from a key to a JSON pointer into the sign-in's answer, which the probe
 *   confirms resolves; and `storageKey`, shorthand for `{<key>: <the token>}`.
 *
 * The value leaves only as the request body the adapter (`integrations/deploy/sign-in-probe.ts`)
 * sends to that one origin, following no redirect: no answer, refusal, log line or stored row holds
 * it, its account, its length or any part of it.
 */

import { serviceRouting } from '@forge/contracts/criterion-probes';
import { secretRefOf, TEST_SECRET_SCOPE } from '@forge/contracts/project-config';
import {
  keySaid,
  parseSecondFactor,
  type SignInBody,
  shown,
} from '../integrations/deploy/index.js';
import { namedSecretMergeDoor } from './named-secret-door.js';
import type { TestingProfile } from './policy-schema.js';
import type { JudgedDeployment } from './testing-secret-values.js';

/** The fields an account may be named by, each also the field its sign-in route reads. judge-login
 * reads the same list (`session.rs`: `ACCOUNT_FIELDS`), held equal by `actor-sign-in.test.ts`. */
export const ACCOUNT_FIELDS = ['email', 'username', 'login', 'identifier'] as const;

export const ACCOUNT_FIELD_KEY = 'accountField';

export function accountFieldRefusal(field: unknown): string | null {
  return typeof field === 'string' && (ACCOUNT_FIELDS as readonly string[]).includes(field)
    ? null
    : `\`${ACCOUNT_FIELD_KEY}\` names the field the sign-in sends the account under, one of ${ACCOUNT_FIELDS.join(', ')}`;
}

/** The list as a refusal names it: `email`, `username`, `login` or `identifier`. */
const FIELDS_SAID = `${ACCOUNT_FIELDS.slice(0, -1)
  .map((f) => `\`${f}\``)
  .join(', ')} or \`${ACCOUNT_FIELDS[ACCOUNT_FIELDS.length - 1]}\``;

/** The keys a secret describes a sign-in with beyond its route (ISS-1141). judge-login reads the
 * same keys (`judge_login/session/described.rs`: `SIGN_IN_KEYS`), held equal by
 * `actor-sign-in.test.ts`. */
export const SIGN_IN_KEYS = ['loginBody', 'tokenPath', 'signInOrigin', 'loginAuth'] as const;

/** The keys a secret describes the browser session with (ISS-1145), and the origin it is written
 * for (ISS-1146). judge-login reads the same keys (`judge_login/session/storage.rs`:
 * `STORAGE_KEYS`), held equal by `actor-sign-in.test.ts`. */
export const STORAGE_KEYS = ['storageKey', 'storage', 'storageOrigin'] as const;

/** The most keys a `storage` map names. */
const STORAGE_MOST = 32;

/** The whole leaves of a `loginBody` replaced with the secret's account and password. */
export const PLACEHOLDERS = ['$account', '$password', '$totp'] as const;

/** The merge that describes a GraphQL sign-in, as the refusals naming the door show it. judge-login
 * names the same (`judge_login/session/described.rs`: `GRAPHQL_SET`), held equal by
 * `actor-sign-in.test.ts`. */
export const GRAPHQL_SET =
  '{"set":{"loginRoute":"https://<host>/graphql","loginBody":{"query":"mutation Login($email: String!, $password: String!) { login(email: $email, password: $password) { access_token } }","variables":{"email":"$account","password":"$password"}},"tokenPath":"/data/login/access_token"}}';

export interface ActorSecret extends SignInBody {
  field: (typeof ACCOUNT_FIELDS)[number];
  route: { path: string } | { url: URL };
  /** The origin the browser session is written for, where the secret names one (ISS-1146). */
  storageOrigin?: string;
}

/** A segment of a pointer as a refusal may say it: a key or an index, never a value. */
const segmentSaid = (k: string) => shown(k) ?? (/^\d{1,4}$/.test(k) ? k : '…');

/** Each string leaf of `v`, with the pointer to it. */
function leavesOf(v: unknown, at: string[] = []): { at: string[]; leaf: string }[] {
  if (typeof v === 'string') return [{ at, leaf: v }];
  if (v === null || typeof v !== 'object') return [];
  return Object.entries(v).flatMap(([k, inner]) => leavesOf(inner, [...at, k]));
}

/** Why `body` is no `loginBody` a sign-in can send; null where it is one. Names keys, never a value. */
export function loginBodyRefusal(body: unknown): string | null {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return "`loginBody` is a JSON object sent as the sign-in's body, whose string leaves that are exactly `$account` or `$password` become the account and password";
  }
  const leaves = leavesOf(body);
  for (const { at, leaf } of leaves) {
    if (!/^\$[A-Za-z_][A-Za-z0-9_]*$/.test(leaf)) continue;
    if ((PLACEHOLDERS as readonly string[]).includes(leaf)) continue;
    const word = shown(leaf.slice(1)) ? `\`${leaf}\`` : 'a `$`-word';
    return `\`loginBody\` at /${at.map(segmentSaid).join('/')} is ${word}, and a leaf is replaced only when it is exactly \`$account\` or \`$password\``;
  }
  if (!leaves.some((l) => l.leaf === '$password')) {
    return '`loginBody` has no leaf that is exactly `$password`, so the sign-in would send no password';
  }
  return null;
}

/** A JSON pointer of non-empty segments, as `tokenPath` and each `storage` value are. */
const isPointer = (p: unknown): p is string =>
  typeof p === 'string' && /^(\/[^/\s]+)+$/.test(p) && p.length <= 256;

/** Why `path` is no `tokenPath`; null where it is a JSON pointer. */
export function tokenPathRefusal(path: unknown): string | null {
  return isPointer(path)
    ? null
    : "`tokenPath` is a JSON pointer to the token in the sign-in's answer, such as `/data/login/access_token`";
}

/** Why `key` is no `storageKey`; null where it is one. */
export function storageKeyRefusal(key: unknown): string | null {
  return typeof key === 'string' && key !== '' && key.length <= 128 && key.trim() === key
    ? null
    : '`storageKey` is the localStorage key the app reads its bearer token from, a non-empty string';
}

/** Why `map` is no `storage` map; null where it is one. Names keys, never a value. */
export function storageRefusal(map: unknown): string | null {
  const entries =
    map !== null && typeof map === 'object' && !Array.isArray(map) ? Object.entries(map) : [];
  if (entries.length === 0 || entries.length > STORAGE_MOST) {
    return `\`storage\` is a JSON object of 1 to ${STORAGE_MOST} localStorage keys, each a JSON pointer into the sign-in's answer, such as {"auth_token":"/data/login/access_token"}`;
  }
  for (const [key, path] of entries) {
    if (key === '' || key.length > 128) {
      return '`storage` names a key that is empty or over 128 characters';
    }
    if (!isPointer(path)) {
      return `\`storage\` at ${keySaid(key)} is no JSON pointer into the sign-in's answer, such as \`/data/login/user\``;
    }
  }
  return null;
}

/** Why `origin` is no origin a key may name; null where it is one: an https origin, or http to this
 * machine alone, written as its own origin is (no path, not even `/`, no user part, query or
 * fragment). */
function originIssue(origin: unknown): boolean {
  let url: URL | null = null;
  try {
    url = typeof origin === 'string' && origin.length <= 256 ? new URL(origin) : null;
  } catch {
    url = null;
  }
  const loopback = url !== null && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  return !(
    url !== null &&
    (url.protocol === 'https:' || (url.protocol === 'http:' && loopback)) &&
    url.origin === origin
  );
}

const ORIGIN_SHAPE =
  '`https://<host>[:<port>]`, or `http://` to this machine alone, with no path, user part, query or fragment, such as `https://admin.example.com`';

/** Why `origin` is no `storageOrigin`; null where it is one. judge-login reads it alike
 * (`judge_login/session/storage.rs`: `storage_origin_refusal`). */
export function storageOriginRefusal(origin: unknown): string | null {
  return originIssue(origin)
    ? `\`storageOrigin\` is the origin the browser session is written for: ${ORIGIN_SHAPE}`
    : null;
}

/** Why `origin` is no `signInOrigin` (ISS-1576); null where it is one. judge-login reads it alike
 * (`judge_login/session/described.rs`: `sign_in_origin_refusal`). */
export function signInOriginRefusal(origin: unknown): string | null {
  return originIssue(origin)
    ? `\`signInOrigin\` is the origin a browser signs in from, sent as the login request's Origin: ${ORIGIN_SHAPE}`
    : null;
}

export function loginAuthRefusal(auth: unknown): string | null {
  return auth === 'basic'
    ? null
    : '`loginAuth` is `basic`: the account and password are sent as `Authorization: Basic` to the sign-in route, with no body; leave it out for a sign-in that takes them in a body';
}

function basicBodyRefusal(o: Record<string, unknown>): string | null {
  const body = ['loginBody', 'totpSeed', 'totpField'].filter((k) => o[k] !== undefined);
  return body.length === 0
    ? null
    : `\`loginAuth\` \`basic\` sends the account and password as a header and no body, and the secret also names ${body.map((k) => `\`${k}\``).join(', ')}, which only a body carries`;
}

/** Why the secret's `storageKey`, `storage` and `storageOrigin` cannot stand together or alone;
 * null where they can. A key named by both maps is refused: which of the two values the app should
 * read is not guessed. An origin with no `storage` or `storageKey` would write nothing there. */
export function sessionKeysRefusal(o: Record<string, unknown>): string | null {
  if (o.storageKey !== undefined) {
    const why = storageKeyRefusal(o.storageKey);
    if (why) return why;
  }
  if (o.storageOrigin !== undefined) {
    const why = storageOriginRefusal(o.storageOrigin);
    if (why) return why;
    if (o.storage === undefined && o.storageKey === undefined) {
      return '`storageOrigin` names where the browser session is written, and the secret names no `storage` or `storageKey` to write there';
    }
  }
  if (o.storage === undefined) return null;
  const why = storageRefusal(o.storage);
  if (why) return why;
  if (typeof o.storageKey === 'string' && Object.hasOwn(o.storage as object, o.storageKey)) {
    return `\`storageKey\` and \`storage\` both name ${keySaid(o.storageKey)}; name it in \`storage\` alone`;
  }
  return null;
}

/** Why the secret's `loginBody`, `tokenPath`, `signInOrigin` or `loginAuth` is unusable; null where none is named or all are usable. */
function signInKeysRefusal(o: Record<string, unknown>): string | null {
  if (o.loginBody !== undefined) {
    const why = loginBodyRefusal(o.loginBody);
    if (why) return why;
  }
  if (o.tokenPath !== undefined) {
    const why = tokenPathRefusal(o.tokenPath);
    if (why) return why;
  }
  if (o.signInOrigin !== undefined) {
    const why = signInOriginRefusal(o.signInOrigin);
    if (why) return why;
  }
  if (o.loginAuth !== undefined) {
    const why = loginAuthRefusal(o.loginAuth) ?? basicBodyRefusal(o);
    if (why) return why;
  }
  return sessionKeysRefusal(o);
}

function keysOf(o: Record<string, unknown>): string {
  const keys = Object.keys(o)
    .map(shown)
    .filter((k): k is string => k !== null)
    .sort();
  return keys.length === 0 ? 'no key judge-login reads' : `keys ${keys.join(', ')}`;
}

const SHAPE = `a JSON object naming \`loginRoute\` (\`<https URL or /path>\`), the account by the field its route reads (${FIELDS_SAID}) and \`password\``;

type OneOf = { why: string } | { one: { key: string; value: string } | null };

function oneOf(o: Record<string, unknown>, keys: readonly string[]): OneOf {
  const found = keys.flatMap((k) => {
    const v = o[k];
    return typeof v === 'string' && v.trim() !== '' ? [{ key: k, value: v.trim() }] : [];
  });
  if (found.length > 1) {
    return { why: `the secret names ${found.map((f) => `\`${f.key}\``).join(' and ')} at once` };
  }
  return { one: found[0] ?? null };
}

function accountOf(o: Record<string, unknown>, at?: SecretAt): OneOf {
  const declared = o[ACCOUNT_FIELD_KEY];
  if (declared !== undefined) {
    const why = accountFieldRefusal(declared);
    if (why) return { why: `the secret's ${why}` };
    const value = o[declared as string];
    if (typeof value !== 'string' || value.trim() === '') {
      return {
        why: `the secret's \`${ACCOUNT_FIELD_KEY}\` is \`${declared as string}\`, and the secret names no account under it`,
      };
    }
    return { one: { key: declared as string, value: value.trim() } };
  }
  const found = oneOf(o, ACCOUNT_FIELDS);
  if (!('why' in found)) return found;
  return {
    why: `${found.why}, and nothing says which the sign-in sends. Settle it without reading or retyping the value: ${mergeDoorAt(at)} {"set":{"${ACCOUNT_FIELD_KEY}":"<the field the sign-in route reads>"}}. ${loginRouteWho(at?.scope)}`,
  };
}

/** A URL a password may be sent to: https, or http to this machine only, with no user part. */
function sendable(url: URL, said: string): { url: URL } | { why: string } {
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
  if (!(url.protocol === 'https:' || (url.protocol === 'http:' && loopback))) {
    return {
      why: `${said} is \`${url.protocol}//\`, and a password is sent over https only (http to this machine alone)`,
    };
  }
  if (url.username !== '' || url.password !== '') {
    return { why: `${said} carries a user part; name the account in its own field` };
  }
  return { url };
}

export type ActorSignIn = NonNullable<TestingProfile['actors'][string]['signIn']>;

export const SIGN_IN_SHAPES = `judge-login and judge-exec take ${SHAPE}; the same with \`"loginAuth":"basic"\` for a route that takes them as HTTP Basic; or a bare password, where the testing profile's actor holds \`signIn\` { loginRoute, email, loginAuth? }`;

/** A value that is no JSON object (a bare password or token): judge-login uses it only beside an actor's `signIn`. */
export function isBareSecret(value: string): boolean {
  try {
    const held: unknown = JSON.parse(value);
    return held === null || typeof held !== 'object' || Array.isArray(held);
  } catch {
    return true;
  }
}

/** What an actor over a bare value is missing, and where a token that signs in as nobody belongs. */
export const BARE_NEEDS_SIGN_IN =
  "a bare value signs in only where the testing profile's actor holds `signIn` { loginRoute, email, loginAuth? }; an API token used as itself is declared under the profile's `services`, not as an actor";

export function withProfileSignIn(value: string, signIn: ActorSignIn | undefined): string {
  if (!signIn) return value;
  let held: unknown = null;
  try {
    held = JSON.parse(value);
  } catch {
    held = null;
  }
  const own = held !== null && typeof held === 'object' && !Array.isArray(held) ? held : null;
  return JSON.stringify(own ? { ...signIn, ...own } : { ...signIn, password: value });
}

/** Where a secret is stored, so a refusal can name the call that fixes it there. */
export interface SecretAt {
  projectId: string;
  scope: string;
  name: string;
  adminOnly?: true;
}

/**
 * The call that adds `loginRoute` to a stored secret without anyone reading or retyping its value
 * (ISS-1140); placeholders where the secret's place is not known. judge-login names the same door.
 */
const mergeDoorAt = (at?: SecretAt) =>
  at
    ? namedSecretMergeDoor(at.projectId, secretRefOf(at.scope, at.name))
    : 'PATCH /api/projects/<id>/variables/<the id of secret://<scope>/<name>>';

export function loginRouteDoor(at?: SecretAt): string {
  const door = mergeDoorAt(at);
  return `${door} {"set":{"loginRoute":"<https URL or /path>"}}; a sign-in that is no \`{<account field>, password}\` POST also sets \`loginBody\` and \`tokenPath\`, a GraphQL one as ${door} ${GRAPHQL_SET}. ${loginRouteWho(at?.scope, at?.adminOnly)}`;
}

export function loginRouteWho(scope?: string, adminOnly?: true): string {
  const admin = 'a project admin (project.admin)';
  if (adminOnly && scope === TEST_SECRET_SCOPE) {
    return `Who makes it: ${admin} alone, since this project is strict or the secret is used beyond testing; a master or run asks them, never retypes the value.`;
  }
  if (scope === undefined) {
    return `Who makes it: ${admin}, or the project's master where the secret's scope is \`${TEST_SECRET_SCOPE}\`; a run asks its master.`;
  }
  return scope === TEST_SECRET_SCOPE
    ? `Who makes it: the project's master or ${admin}; a run asks its master.`
    : `Who makes it: ${admin} alone, since the scope is not \`${TEST_SECRET_SCOPE}\`; a master or run asks them, never retypes the value.`;
}

/**
 * The secret's sign-in, or why it is no sign-in the probe can make. A `why` names keys and the
 * kind, never a value; `at` lets a missing route name the exact call that adds one.
 */
export function parseActorSecret(
  value: string,
  at?: SecretAt,
): { secret: ActorSecret } | { why: string } {
  let o: unknown;
  try {
    o = JSON.parse(value);
  } catch {
    o = null;
  }
  if (o === null || typeof o !== 'object' || Array.isArray(o)) {
    return {
      why: `the secret is not the self-describing form judge-login signs in with (${SHAPE})`,
    };
  }
  const obj = o as Record<string, unknown>;
  const kindName = shown(obj.kind);
  const kind = kindName ? ` (kind \`${kindName}\`)` : '';
  const password = obj.password;
  if (typeof password !== 'string' || password === '') {
    return {
      why: `the secret${kind} names no \`password\` (it holds ${keysOf(obj)}), so it is the credential itself and no sign-in`,
    };
  }
  const account = accountOf(obj, at);
  if ('why' in account) return account;
  if (!account.one) {
    return {
      why: `the secret${kind} names no account (it holds ${keysOf(obj)}); name it by the field its sign-in route reads: ${FIELDS_SAID}`,
    };
  }
  const route = oneOf(obj, ['loginRoute']);
  if ('why' in route) return route;
  if (!route.one) {
    return {
      why: `the secret${kind} names no sign-in route (it holds ${keysOf(obj)}), and a testing profile declares none, so where to sign in is not known and nothing is guessed; add \`loginRoute\` without retyping the value: ${loginRouteDoor(at)}`,
    };
  }
  const target = routeOf(route.one.value);
  if ('why' in target) return target;
  const keysWhy = signInKeysRefusal(obj);
  if (keysWhy) return { why: `the secret${kind}'s ${keysWhy}` };
  const second = parseSecondFactor(obj);
  if ('why' in second) return { why: `the secret${kind}'s ${second.why}` };
  return {
    secret: {
      field: account.one.key as ActorSecret['field'],
      account: account.one.value,
      password,
      route: target,
      ...second.second,
      ...(obj.loginBody !== undefined && { template: obj.loginBody as Record<string, unknown> }),
      ...(obj.tokenPath !== undefined && { tokenPath: obj.tokenPath as string }),
      ...(obj.signInOrigin !== undefined && { signInOrigin: obj.signInOrigin as string }),
      ...(obj.loginAuth === 'basic' && { basic: true as const }),
      ...(obj.storage !== undefined && { storage: obj.storage as Record<string, string> }),
      ...(obj.storageKey !== undefined && { storageKey: obj.storageKey as string }),
      ...(obj.storageOrigin !== undefined && { storageOrigin: obj.storageOrigin as string }),
    },
  };
}

/** Why `route` is no `loginRoute` a sign-in can use, as a secret's own is read; null where it is one. */
export function loginRouteRefusal(route: string): string | null {
  if (route.trim() === '' || route !== route.trim()) {
    return '`loginRoute` is `[POST ]<https URL | /path>`, with no space around it';
  }
  const target = routeOf(route);
  return 'why' in target ? target.why : null;
}

/** The route a secret names: `[POST ]<https URL | /path>`. Another method is refused. */
function routeOf(route: string): ActorSecret['route'] | { why: string } {
  let rest = route;
  const space = route.indexOf(' ');
  if (space > 0 && /^[A-Z]+$/.test(route.slice(0, space))) {
    const method = route.slice(0, space);
    if (method !== 'POST') {
      return { why: `the secret's sign-in route is a \`${method}\`; a sign-in is a POST` };
    }
    rest = route.slice(space + 1).trim();
  }
  if (rest.startsWith('/')) return { path: rest };
  let url: URL;
  try {
    url = new URL(rest);
  } catch {
    return { why: "the secret's sign-in route is neither a URL nor a `/path`" };
  }
  return sendable(url, "the secret's sign-in route");
}

/**
 * The URL to sign in at: the secret's own, or its path on the origin of `deployment` that answers
 * it. A path with no deployment, or an environment whose origins cannot say, is not guessed.
 */
export function signInUrl(
  route: ActorSecret['route'],
  deployment: JudgedDeployment | null,
): { url: URL } | { why: string } {
  if ('url' in route) return { url: route.url };
  const { path } = route;
  if (!deployment) {
    return {
      why: `the secret names the sign-in path \`${path}\`, and no environment names this profile, so which origin answers it is not known`,
    };
  }
  const env = `environment \`${deployment.environment}\``;
  let origin: string | null = deployment.url;
  if (Object.keys(deployment.services).length > 0) {
    if (deployment.routes === null) {
      return {
        why: `${env} declares services and no \`routes\`, so which origin answers \`${path}\` is not known`,
      };
    }
    const owner = serviceRouting(path, deployment.routes);
    if (owner) origin = deployment.services[owner.service] ?? null;
  }
  if (origin === null) return { why: `${env} declares no origin that answers \`${path}\`` };
  let url: URL;
  try {
    url = new URL(path, origin);
  } catch {
    return { why: `\`${path}\` does not join ${env}'s origin` };
  }
  return sendable(url, `${env}'s origin`);
}
