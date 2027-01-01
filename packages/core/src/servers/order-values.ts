import { isServerSecretReference } from '@forge/contracts/servers';
import type { Refusal } from '../lib/refusal.js';
import { screenText } from './screen-text.js';

const SHAPE_CODE = 'SERVER_COMMAND_PARAM_SHAPE';

export const refuse = (path: string, detail: string): Refusal => ({
  code: SHAPE_CODE,
  path,
  detail,
});

// a camelCase word: letters only, each hump a capital then lower-case letters, no two capitals side
// by side, and every hump of four letters or more holds a vowel, the shape a field name takes
const CAMEL_WORD = /^[A-Za-z][a-z]{0,11}(?:[A-Z][a-z]{1,11}){1,5}$/;
const isCamelWord = (w: string): boolean =>
  CAMEL_WORD.test(w) &&
  (w.match(/[A-Z]?[a-z]+/g) ?? []).every((hump) => hump.length < 4 || /[aeiouy]/i.test(hump));

/**
 * A key as a refusal prints it: a field name, else a placeholder, so a refusal never echoes text it
 * refused. A field name is up to six snake_case words, each either short (at most 12 characters,
 * at most two digits) or a camelCase word (`bindingConfig`, ISS-2421): a generated secret is long
 * and mixes digits and capitals at random, which neither shape holds.
 */
export function keyShown(key: string, index: number): string {
  const words = key.split('_');
  const plain =
    /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(key) &&
    words.length <= 6 &&
    words.every(
      (w) => (w.length <= 12 && (w.match(/\d/g) ?? []).length <= 2) || isCamelWord(w),
    );
  return plain ? key : `<key #${index}>`;
}

// ---- Typed values ----------------------------------------------------------------------------

type ValueType = { name: string; legal: string; test: (v: string) => boolean };

const IMAGE_TAG =
  /^(?:v?[0-9][0-9A-Za-z._-]{0,63}|latest|stable|main|master|dev|stg|prod|production|staging)$/;
const IMAGE_REF =
  /^(?:[a-z0-9][a-z0-9.-]{0,253}(?::[0-9]{1,5})?\/)?[a-z0-9][a-z0-9._-]{0,127}(?:\/[a-z0-9][a-z0-9._-]{0,127}){0,5}(?::([A-Za-z0-9_][A-Za-z0-9_.-]{0,127}))?(?:@sha256:[a-f0-9]{64})?$/;

/** An image reference with a tag or a digest: a bare `name` or `name:word` is no image (`admin:Secret123` reads as one). */
export function isImageRef(v: string): boolean {
  const m = IMAGE_REF.exec(v);
  if (!m) return false;
  const tag = m[1];
  const digest = v.includes('@sha256:');
  if (tag !== undefined) return IMAGE_TAG.test(tag);
  return digest;
}

// lower-case only, and a dotted name ends in letters: a JWT or a SendGrid key is dotted, mixed-case text
const HOST_LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const FQDN = new RegExp(`^(?=.{1,253}$)${HOST_LABEL}(?:\\.${HOST_LABEL})*\\.[a-z]{2,24}$`);
const HOST_PORT = new RegExp(`^${HOST_LABEL}(?:\\.${HOST_LABEL})*:[0-9]{1,5}$`);
const IPV4 = /^(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

/** A hostname that has a dot (or an IPv4, or a `host:port`): a lone lower-case word is no hostname, it may be anything. */
export function isHostname(v: string): boolean {
  return FQDN.test(v) || IPV4.test(v) || HOST_PORT.test(v);
}

const IPV4_OCTET = '(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)';
const IPV4_ADDR = `${IPV4_OCTET}(?:\\.${IPV4_OCTET}){3}`;
const CIDR_ITEM = new RegExp(`^${IPV4_ADDR}(?:/(?:3[0-2]|[12]?\\d))?$`);

/** A comma-separated list of IPv4 addresses or networks (prefix 0-32), no spaces and no empty element. */
export function isIpList(v: string): boolean {
  return v.length <= 400 && v.split(',').every((i) => CIDR_ITEM.test(i));
}

export const IP_LIST_LEGAL =
  'a comma-separated list of IPv4 addresses or networks with a prefix from 0 to 32, such as 10.0.0.1,192.168.0.0/24 (no spaces, no empty element, up to 400 characters)';

const ENUM_WORDS: ReadonlySet<string> = new Set(
  [
    'trace,debug,info,warn,warning,error,fatal,silent,quiet,verbose',
    'development,production,staging,test,testing,local,dev,stg,prod',
    'live,sandbox,strong,weak,strict,relaxed,default,none,auto,manual',
    'on,off,yes,no,enabled,disabled,required,optional,require,disable,allow,prefer',
    'bcrypt,argon2,scrypt,pbkdf2,rs256,hs256,es256,ps256,eddsa',
    'vault,aws,gcp,azure,env,file,k8s,kubernetes,docker,host,json,text,yaml,utc',
    'http,https,tcp,udp,grpc,debug,mysql,postgres,redis,sqlite,s3,smtp',
  ].flatMap((l) => l.split(',')),
);

const URL_SCHEMES = new Set([
  'http:',
  'https:',
  'postgres:',
  'postgresql:',
  'redis:',
  'rediss:',
  'mysql:',
  'mongodb:',
  'mongodb+srv:',
  'amqp:',
  'amqps:',
  'ws:',
  'wss:',
  'grpc:',
  'tcp:',
  'nats:',
  'kafka:',
  's3:',
  'ftp:',
  'sftp:',
]);

const NUMBER = /^-?[0-9]{1,15}(?:\.[0-9]{1,6})?$/;
const DURATION = /^[0-9]{1,5}(?:ms|s|m|h|d)$/;
const SEMVER = /^v?[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const PATH = /^\.{0,2}\/[A-Za-z0-9._/@+-]{1,200}$/;
const DIGEST = /^sha256:[a-f0-9]{64}$/;

const isEnumWord = (v: string) => ENUM_WORDS.has(v.toLowerCase());
export const isPath = (v: string) => PATH.test(v) && !v.split('/').includes('..');

/** A URL with no userinfo, a known scheme, a short path and a query of typed scalars only. */
export function isPlainUrl(v: string): boolean {
  if (v.length > 400 || !/^[a-z][a-z0-9+.-]*:\/\//.test(v)) return false;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return false;
  }
  if (!URL_SCHEMES.has(u.protocol) || u.username !== '' || u.password !== '') return false;
  if (
    v
      .slice(v.indexOf('//') + 2)
      .split(/[/?#]/)[0]
      ?.includes('@')
  )
    return false;
  if (u.hash !== '') return false;
  if (u.pathname.length > 128 || u.pathname.split('/').some((s) => s.length > 32)) return false;
  for (const [k, val] of u.searchParams) {
    if (!/^[A-Za-z_][A-Za-z0-9_.-]{0,40}$/.test(k)) return false;
    if (
      !(NUMBER.test(val) || /^(?:true|false)$/i.test(val) || DURATION.test(val) || isEnumWord(val))
    )
      return false;
  }
  return true;
}

export const ENV_VALUE_TYPES: readonly ValueType[] = [
  { name: 'number', legal: 'a number such as 3600', test: (v) => NUMBER.test(v) },
  { name: 'boolean', legal: 'true or false', test: (v) => /^(?:true|false)$/i.test(v) },
  {
    name: 'enum',
    legal: 'one word of the closed vocabulary (debug, production, bcrypt, ...)',
    test: isEnumWord,
  },
  { name: 'duration', legal: 'a duration such as 15m or 1h', test: (v) => DURATION.test(v) },
  { name: 'semver', legal: 'a version such as 1.4.2 or v1.4.2', test: (v) => SEMVER.test(v) },
  {
    name: 'url',
    legal: 'a URL without userinfo (no user:password@) and with a query of plain scalars',
    test: isPlainUrl,
  },
  {
    name: 'path',
    legal: 'an absolute or ./ relative path of letters, digits and . _ / @ + -',
    test: isPath,
  },
  { name: 'hostname', legal: 'a dotted hostname, an IPv4 address or host:port', test: isHostname },
  { name: 'ip-list', legal: IP_LIST_LEGAL, test: isIpList },
  {
    name: 'image',
    legal: 'an image reference with a version tag or a sha256 digest',
    test: isImageRef,
  },
  { name: 'digest', legal: 'sha256:<64 hex>', test: (v) => DIGEST.test(v) },
  {
    name: 'secret',
    legal:
      'secret://<name> (a secret the machine already holds) or secret://<scope>/<name> (a secret this project holds, handed to the machine at claim)',
    test: isServerSecretReference,
  },
];

export const ENV_LEGAL = ENV_VALUE_TYPES.map((t) => t.name).join(', ');

// a path value is legal only under a name that says it holds a path (`*_FILE`, `*_DIR`, `PWD`, ...):
// a path under `PASSWORD` is not where a secret is kept, it is a value the name does not explain
const PATH_NAME_LAST_WORDS: ReadonlySet<string> = new Set([
  'FILE',
  'FILES',
  'PATH',
  'PATHS',
  'DIR',
  'DIRS',
  'DIRECTORY',
  'HOME',
  'ROOT',
  'CONFIG',
  'SOCKET',
  'WORKDIR',
  'PWD',
  'OLDPWD',
  'CWD',
]);
const isPathName = (name: string) =>
  PATH_NAME_LAST_WORDS.has(
    name
      .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
      .toUpperCase()
      .split('_')
      .pop() as string,
  );

/** The type a `set_env` value is under `name`, or null: the value is an unknown shape. */
export function envValueType(v: string, name?: string): string | null {
  const type = ENV_VALUE_TYPES.find((t) => t.test(v))?.name ?? null;
  if (type === 'path' && name !== undefined && !isPathName(name)) return null;
  return type;
}

/** A name that says it holds addresses: its refusal also teaches the ip-list shape. */
export const isIpNamed = (name: string) =>
  /(?:^|[_-])(?:ip|ips|cidr|cidrs)(?:$|[_-])|(?:deny|allow|block|white|black)list/i.test(name);

export const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

// a name that says it holds a credential: long words anywhere, short ones as a whole word or a suffix
const SECRET_LONG = /password|passwd|passphrase|token|secret|credential|private|bearer/i;
const SECRET_SHORT = new Set(['key', 'pw', 'pass', 'cred', 'creds', 'dsn', 'auth', 'sig']);
// a word saying the name is absent ("NOPW": a URL without its password)
const NEGATED = /^(?:no|non|without)(?:pw|pass|password|key|token|secret|auth)$/;
// words after the credential word that still name the credential's own value (SECRET_KEY_BASE, SESSION_SECRET_VALUE)
const VALUE_WORDS = new Set([
  'value',
  'base',
  'data',
  'string',
  'content',
  'text',
  'hash',
  'raw',
  'plain',
]);
const credentialWord = (w: string): boolean =>
  !NEGATED.test(w) && (SECRET_LONG.test(w) || SECRET_SHORT.has(w));

/**
 * Whether a name (an object key, an env name) says its value is a credential, read as a screen reads
 * it. The ONE rule: the order door refuses a typed value under such a name and the history withholds
 * one, so the two never disagree (ISS-1959, ISS-1960). The LAST credential word decides, with what
 * follows it: nothing, or only value words (SECRET_KEY_BASE, SESSION_SECRET_VALUE), is a credential;
 * any other word after it makes the name a locator or a setting about the credential
 * (PASSWORD_FILE, PASSWORD_MIN_LENGTH, TOKEN_TTL_SECONDS, PASSWORD_REQUIRE_SYMBOL). PWD (a working directory) and a
 * negated word (DB_URL_NOPW) are no credential names.
 */
export function isSecretNamed(rawKey: string): boolean {
  const key = screenText(rawKey);
  // a public key is no secret; its value must still be a typed shape, a key line the text rule reads
  if (/public/i.test(key) && !SECRET_LONG.test(key)) return false;
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  let last = -1;
  words.forEach((w, i) => {
    if (credentialWord(w)) last = i;
  });
  if (last >= 0) {
    const after = words.slice(last + 1);
    return after.every((w) => VALUE_WORDS.has(w));
  }
  // a run-together name (APIKEY, DBPW, userpass) ends in the credential word
  const flat = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  return words.length === 1 && !NEGATED.test(flat) && /(?:key|pw|dsn|pass)$/.test(flat);
}
