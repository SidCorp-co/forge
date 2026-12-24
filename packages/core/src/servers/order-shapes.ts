// The order door decides by the shape each (kind, action) ALLOWS, never by a table of what a secret
// looks like (ISS-1889, REQ-126 BC-8). A denylist is an open set (every judge round found a new
// CLI, language or token shape); an allowlist is closed, a refusal names what is legal, and a new
// legitimate shape is one row here.
//
//   params   every action takes a closed set of fields, each typed (a target, a whole number, a
//            version tag, an image reference, ...). Restart, scale, deploy and every other
//            structured action carry no free text: an unknown field is refused whatever its name.
//   env      a `set_env` value is one of ENV_VALUE_TYPES; anything else is an unknown shape.
//   argv     a `set_command` / `exec` / session-line argv names a client and the flags that client
//            may carry (CLIENT_ROWS); an unlisted client, subcommand, flag or value is refused and
//            the refusal offers the human-read route.
//   prose    a note is a reason: words, up to NOTE_MAX characters; a value shape is refused with
//            "write a reason, not a value".
//
// Honest limits, stated where they are decided: a value that is a legal shape AND a secret (a
// numeric PIN under a password name, an `admin:pw` that reads as image `name:tag` is closed by the
// tag grammar, a dictionary word as a prose-note password) cannot be told apart by shape. The vault
// holds secrets; an order names them by `secret://<name>`.
//
// A refusal names the (kind, action), the field and the legal shapes, and never echoes the value.

import { SERVER_DATA_READ_LIMITS, SERVER_DATA_READS } from '@forge/contracts/server-data-reads';
import { isServerDeployTag, type ServerKind } from '@forge/contracts/servers';
import { registerKeyScreen } from '../lib/key-screen.js';
import type { Refusal } from '../lib/refusal.js';
import { argvFault } from './order-argv.js';
import {
  ENV_KEY,
  ENV_LEGAL,
  envValueType,
  isImageRef,
  isSecretNamed,
  keyShown,
  refuse,
} from './order-values.js';

export { argvFault, CLIENT_ROWS, lineShapeFault } from './order-argv.js';
export {
  ENV_VALUE_TYPES,
  envValueType,
  isHostname,
  isImageRef,
  isPlainUrl,
  keyShown,
} from './order-values.js';

export const NOTE_MAX = 200;

// ---- Parameters per (kind, action) -------------------------------------------------------------

type FieldType =
  | 'workload'
  | 'k8sObject'
  | 'hostTarget'
  | 'name'
  | 'replicas'
  | 'index'
  | 'tail'
  | 'since'
  | 'version'
  | 'image'
  | 'env'
  | 'unset'
  | 'argv'
  | 'dataRead'
  | 'site'
  | 'alertState'
  | 'rows';
type Field = readonly [FieldType, boolean];

const FIELD_LEGAL: Record<FieldType, string> = {
  workload: '<deployment|statefulset|daemonset>/<lower-case name>',
  k8sObject: '<deployment|statefulset|service|configmap>/<lower-case name>',
  hostTarget: '[systemd:|docker:]<unit or container name>',
  name: 'a letter or digit, then letters, digits, dot, dash or underscore (up to 128)',
  replicas: 'a whole number from 0 to 50',
  index: 'a whole number from 0 to 49',
  tail: 'a whole number from 1 to 500',
  since: 'a number and one of s, m, h, d, such as 30m',
  version:
    'an image tag of 1 to 128 letters, digits, _ . -, not starting . or -, and not latest, such as v1.4.2 or 2024-12-01.3',
  image: 'an image reference with a version tag or a sha256 digest',
  env: `an object of up to 50 NAME: value pairs; each value one of ${ENV_LEGAL}`,
  unset: 'a list of up to 50 different variable names',
  argv: 'a list of up to 40 words: a listed client, its listed flags and typed values',
  dataRead: SERVER_DATA_READS.join(', '),
  site: `a site's id, or for site_status part of its name: letters, digits, spaces and . _ ' & - (up to ${SERVER_DATA_READ_LIMITS.site})`,
  alertState: 'open or all',
  rows: `a whole number from 1 to ${SERVER_DATA_READ_LIMITS.rows}`,
};

const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const FIELD_TEST: Record<Exclude<FieldType, 'env' | 'unset' | 'argv'>, (v: unknown) => boolean> = {
  workload: (v) =>
    typeof v === 'string' &&
    /^(deployment|statefulset|daemonset)\/[a-z0-9][a-z0-9.-]{0,127}$/.test(v),
  k8sObject: (v) =>
    typeof v === 'string' &&
    /^(deployment|statefulset|service|configmap)\/[a-z0-9][a-z0-9.-]{0,127}$/.test(v),
  hostTarget: (v) =>
    typeof v === 'string' && /^(?:(?:systemd|docker):)?[A-Za-z0-9][A-Za-z0-9_.@-]{0,127}$/.test(v),
  name: (v) => typeof v === 'string' && NAME.test(v),
  replicas: (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 50,
  index: (v) => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 49,
  tail: (v) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 500,
  since: (v) => typeof v === 'string' && /^[1-9][0-9]{0,3}[smhd]$/.test(v),
  version: (v) => isServerDeployTag(v),
  image: (v) => typeof v === 'string' && isImageRef(v),
  dataRead: (v) => (SERVER_DATA_READS as readonly unknown[]).includes(v),
  site: (v) =>
    typeof v === 'string' &&
    v.length <= SERVER_DATA_READ_LIMITS.site &&
    /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._'&-]*$/u.test(v) &&
    !v.includes('--'),
  alertState: (v) => v === 'open' || v === 'all',
  rows: (v) =>
    Number.isInteger(v) && (v as number) >= 1 && (v as number) <= SERVER_DATA_READ_LIMITS.rows,
};

const req = (t: FieldType): Field => [t, true];
const opt = (t: FieldType): Field => [t, false];

/** What each (kind, action) takes: field -> [type, required]. An action not listed takes nothing but `target`. */
function tableOf(kind: ServerKind, action: string): Record<string, Field> | null {
  const target = req(kind === 'k8s' ? 'workload' : kind === 'host' ? 'hostTarget' : 'name');
  const T = { target };
  if (kind === 'k8s') {
    switch (action) {
      case 'status':
      case 'events':
      case 'metrics':
      case 'restart':
      case 'rollback':
        return T;
      case 'logs':
        return { ...T, tail: opt('tail'), since: opt('since') };
      case 'set_env':
        return { ...T, env: opt('env'), unset: opt('unset'), container: opt('name') };
      case 'set_command':
        return { ...T, command: req('argv'), container: opt('name') };
      case 'deploy':
        return { ...T, image: req('image'), container: opt('name') };
      case 'scale':
        return { ...T, replicas: req('replicas') };
      case 'delete':
        return { target: req('k8sObject') };
      case 'exec':
        return { ...T, command: req('argv'), container: opt('name'), index: opt('index') };
      case 'delete_pod':
        return { ...T, index: opt('index') };
      case 'backup_db':
        return { ...T, db: req('name'), user: opt('name') };
      case 'data_read':
        return {
          read: req('dataRead'),
          site: opt('site'),
          state: opt('alertState'),
          limit: opt('rows'),
        };
      default:
        return null;
    }
  }
  switch (action) {
    case 'status':
    case 'events':
    case 'metrics':
    case 'restart':
    case 'rollback':
      return kind === 'docker' && action === 'events' ? { ...T, since: opt('since') } : T;
    case 'logs':
      // a managed platform's log door takes a line count only; docker and a host take `since` as well
      return kind === 'docker' || kind === 'host'
        ? { ...T, tail: opt('tail'), since: opt('since') }
        : { ...T, tail: opt('tail') };
    case 'set_env':
      return { ...T, env: opt('env'), unset: opt('unset') };
    case 'deploy':
      // a docker or host machine may deploy by the operator's script, named, instead of a target
      if (kind === 'docker')
        return { target: opt('name'), version: opt('version'), script: opt('name') };
      return kind === 'host' ? { version: opt('version'), script: opt('name') } : T;
    case 'read':
      return kind === 'docker' || kind === 'host' ? { name: req('name') } : null;
    case 'exec':
      // exec reaches here for docker and the managed platform (k8s is above); only the platform names a compose service
      return kind === 'docker'
        ? { ...T, command: req('argv') }
        : { ...T, command: req('argv'), index: opt('index'), composeService: opt('name') };
    case 'backup_db':
      return { ...T, db: req('name'), user: opt('name') };
    default:
      return null;
  }
}

const describeTable = (t: Record<string, Field>) =>
  Object.entries(t)
    .map(([k, [type, required]]) => `${k}${required ? '' : '?'}: ${FIELD_LEGAL[type]}`)
    .join('; ');

/**
 * The refusal for params that are not exactly what this (kind, action) takes; null when they are.
 * Unknown fields (the free-text ones above all) are refused whatever their name, an invisible
 * character inside a name makes it another name, and no value is echoed.
 */
export function orderParamsFault(
  kind: ServerKind,
  action: string,
  params: Record<string, unknown>,
  label = 'params',
): Refusal | null {
  const table = tableOf(kind, action);
  const at = `${kind} ${action}`;
  if (!table) return refuse(`/${label}`, `${at} takes no params in this door`);
  const legal = `${at} takes { ${describeTable(table)} }; it takes no free text`;
  for (const [n, key] of Object.keys(params).entries()) {
    if (!(key in table)) {
      return refuse(
        `/${label}/${keyShown(key, n)}`,
        `${at}: field ${keyShown(key, n)} is not one it takes. ${legal}`,
      );
    }
  }
  for (const [key, [type, required]] of Object.entries(table)) {
    const value = params[key];
    const where = `/${label}/${key}`;
    if (value === undefined) {
      if (required) return refuse(where, `${at}: ${key} is required. ${key}: ${FIELD_LEGAL[type]}`);
      continue;
    }
    const fault =
      type === 'env'
        ? envFault(at, where, value)
        : type === 'unset'
          ? unsetFault(at, where, value)
          : type === 'argv'
            ? argvFault(at, where, value, action === 'exec' ? 'exec' : 'set_command')
            : FIELD_TEST[type](value)
              ? null
              : refuse(where, `${at}: ${key} is not a legal value. ${key}: ${FIELD_LEGAL[type]}`);
    if (fault) return fault;
  }
  if (action === 'deploy' && (kind === 'docker' || kind === 'host')) {
    const script = params.script !== undefined;
    if (script && params.target !== undefined) {
      return refuse(
        `/${label}/target`,
        `${at}: a script deploy names the script, not a target; send "script" or "target", not both`,
      );
    }
    if (!script && params.target === undefined) {
      return refuse(
        `/${label}/script`,
        `${at}: name what to deploy: "script" (the operator's deploy script)${kind === 'docker' ? ' or "target" (a container)' : ', a host deploys by script only'}`,
      );
    }
  }
  const both = Array.isArray(params.unset) && params.env && typeof params.env === 'object';
  if (both) {
    const set = Object.keys(params.env as object);
    if ((params.unset as unknown[]).some((k) => typeof k === 'string' && set.includes(k))) {
      return refuse(`/${label}/unset`, `${at}: a variable is set or unset, not both`);
    }
  }
  return null;
}

const BARE_SCALARS: ReadonlySet<string> = new Set([
  'number',
  'boolean',
  'enum',
  'duration',
  'semver',
]);

function envFault(at: string, where: string, value: unknown): Refusal | null {
  const legal = `${at}: env is ${FIELD_LEGAL.env}`;
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return refuse(where, legal);
  const entries = Object.entries(value);
  if (entries.length === 0 || entries.length > 50) return refuse(where, legal);
  for (const [n, [k, v]] of entries.entries()) {
    const shown = keyShown(k, n);
    if (!ENV_KEY.test(k)) {
      return refuse(
        `${where}/${shown}`,
        `${at}: an env name is a letter or underscore then letters, digits or underscores (up to 128)`,
      );
    }
    if (typeof v !== 'string' || v.length > 400) {
      return refuse(
        `${where}/${shown}`,
        `${at}: the value of ${shown} is an unknown shape; it is one of ${ENV_LEGAL}`,
      );
    }
    // a bare scalar (number, boolean, enum word, duration, version) under a name whose last word says
    // it IS a credential (`DB_PASSWORD`, `SECRET_KEY_BASE`; `PASSWORD_FILE` and `PASSWORD_MIN_LENGTH` are locators and
    // settings, `isSecretNamed` reads the whole name, as the history does) is a typed secret; a locator value (URL, path, host, image) carries none
    if (isSecretNamed(k) && BARE_SCALARS.has(envValueType(v) ?? '')) {
      return refuse(
        `${where}/${shown}`,
        `${at}: ${shown} is a secret-named variable, so its value is only a secret reference: secret://<name> (a secret the machine already holds). A secret is never typed in an order; keep it on the machine and order it as secret://<name>`,
      );
    }
    if (envValueType(v, k) === null) {
      return refuse(
        `${where}/${shown}`,
        `${at}: the value of ${shown} is an unknown shape and is refused unclassified; a value is one of ${ENV_LEGAL} (a path only under a name ending FILE, PATH, DIR, HOME, ROOT or CONFIG). A secret is never typed here: keep it on the machine and order it as secret://<name>`,
      );
    }
  }
  return null;
}

function unsetFault(at: string, where: string, value: unknown): Refusal | null {
  const ok =
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= 50 &&
    new Set(value).size === value.length &&
    value.every((k) => typeof k === 'string' && ENV_KEY.test(k));
  return ok ? null : refuse(where, `${at}: unset is ${FIELD_LEGAL.unset}`);
}
// ---- Prose: a reason, not a value --------------------------------------------------------------

const PROSE_WORD = /^[\p{L}\p{M}]+(?:['’-][\p{L}\p{M}]+)*$/u;
const IDEOGRAPH = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
// labels a reason may carry: a date, a time, an issue or requirement key, a short number
const LABEL =
  /^(?:\d{4}-\d{2}-\d{2}|\d{1,2}:\d{2}Z?|[A-Z]{2,6}-\d{1,5}|\d{1,3}|[a-z]{1,4}\d{1,2}[a-z]?)$/;

export function isProseWord(raw: string): boolean {
  const w = raw.replace(/^[("'“‘]+/, '').replace(/[.,;:!?)"'”’]+$/, '');
  if (w === '') return true;
  if (LABEL.test(w)) return true;
  if (IDEOGRAPH.test(w)) return /^[\p{L}\p{M}]+$/u.test(w);
  return PROSE_WORD.test(w) && w.length <= 24 && !/\p{Ll}\p{Lu}/u.test(w);
}

// a version number (0.13.0, v1.2) and a two-part command or label of prose words (migrate:status)
const VERSION = /^v?\d{1,4}(?:\.\d{1,4}){1,3}$/;

/** A word of a note: prose, a version number, a `word:word` pair, or words joined by a semicolon. */
function isNoteWord(raw: string): boolean {
  if (isProseWord(raw)) return true;
  const w = raw.replace(/^[("'“‘`]+/, '').replace(/[.,;:!?)"'”’`]+$/, '');
  if (VERSION.test(w)) return true;
  if (/^[\p{L}\p{M}-]+(?::[\p{L}\p{M}-]+)+$/u.test(w)) {
    return w.split(':').every((part) => isProseWord(part));
  }
  return w.includes(';') && w.split(';').every((part) => part === '' || isNoteWord(part));
}

/** The offending token as the refusal shows it: a word that looks like a credential (mixed case with digits, an assignment, a URL, a long token) is masked, never echoed. */
function shownToken(raw: string): string {
  const w = raw.length > 40 ? `${raw.slice(0, 4)}…` : raw;
  const looksSecret =
    /[=@]|:\/\//.test(raw) ||
    raw.length > 24 ||
    (/\d/.test(raw) && /[A-Za-z]/.test(raw));
  return looksSecret ? `“${raw.slice(0, 2)}…” (${raw.length} characters, masked)` : `“${w}”`;
}

/**
 * The refusal for a note, a role or a reason that is not prose: a reason is words (letters), two at
 * least and up to NOTE_MAX characters; a token mixing digits, symbols or cases, a URL, an assignment
 * or a single bare word is a value. null when it is clean or absent.
 */
export function proseFault(text: string | undefined, where: string, minWords = 2): Refusal | null {
  if (text === undefined) return null;
  const field = where.split('/').pop() || 'text';
  if (text.length > NOTE_MAX) {
    return refuse(
      where,
      `${field} is over ${NOTE_MAX} characters; write a reason in a sentence or two, not a payload`,
    );
  }
  const words = text.trim().split(/\s+/);
  const sentence =
    words.length === 1 &&
    /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]{4,}$/u.test(
      text.trim(),
    );
  const offending = words.find((w) => !isNoteWord(w));
  if ((words.length < minWords && !sentence) || offending !== undefined) {
    const named =
      offending === undefined
        ? `it has ${words.length} word${words.length === 1 ? '' : 's'}, and at least ${minWords} are needed`
        : `the token ${shownToken(offending)} reads as a value`;
    return refuse(
      where,
      `${field} write a reason, not a value: ${named}. A note is prose of at least ${minWords === 1 ? 'one word' : 'two words'} (letters, with an issue key, a date, a version number, a short number, or a command like migrate:status), up to ${NOTE_MAX} characters. A token with digits mixed into letters, symbols, a URL, an assignment or a single bare word reads as a value, so it is refused; keep any credential on the machine and name it by secret://<name>`,
    );
  }
  return null;
}

// the request validator names keys in its refusals: a key that is no plain name is hidden there too
registerKeyScreen((key) => keyShown(key, 0).startsWith('<key'));
