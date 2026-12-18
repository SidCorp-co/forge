// What a MACHINE REPORTS BACK, by the same inverted burden of proof as an order (ISS-1847 BC-8,
// ISS-1889): a report's result, its before and after, a certificate's comment and a session's
// entries are kept only in shapes core can type (a status word, a number, a version, a digest, a
// timestamp, a hostname, a path, a secret:// reference, a public key, a short sentence of plain
// words), and anything else is WITHHELD: a fixed placeholder takes its place, naming the (kind,
// action), the field and the reason, and the text is never stored or served raw. A report is never
// refused for it (the machine already ran the action); the value only stays on the machine. A value
// under a secret-named key is withheld whatever its shape. The same functions run when a row is
// SERVED, so a row stored before this rule reads withheld with no migration. No word, client or
// language table: the rows are value shapes (order-values.ts) and the shared scrubber.

import { isServerSecretReference } from '@forge/contracts/servers';
import { isProseWord, NOTE_MAX } from './order-shapes.js';
import { envValueType, isPath } from './order-values.js';
import { screenText } from './screen-text.js';

/** Where a withheld value was: a placeholder names it by (kind, action) and field, never by the value. */
export interface ReportContext {
  kind?: string | undefined;
  action?: string | undefined;
  field: string;
}

const LINE_MAX = 2 * NOTE_MAX;
const DEPTH_MAX = 8;

export type WithheldReason = 'unknown shape' | 'secret-named field' | 'too long';

/** The placeholder; it is itself made of typed tokens, so storing and serving it twice changes nothing. */
export function withheldMark(ctx: ReportContext, reason: WithheldReason = 'unknown shape'): string {
  const who = [ctx.kind, ctx.action]
    .filter((w): w is string => Boolean(w) && /^[a-z][a-z0-9_]{0,23}$/.test(w as string))
    .join(' ');
  return `[withheld: ${who ? `${who} ` : ''}${ctx.field}, ${reason}]`;
}

// a name that says it holds a credential: long words anywhere, short ones as a whole word or a suffix
const SECRET_LONG = /password|passwd|passphrase|token|secret|credential|private|bearer/i;
const SECRET_SHORT = new Set(['key', 'pw', 'pwd', 'pass', 'cred', 'creds', 'dsn', 'auth', 'sig']);

/** Whether a name (an object key, an env name) says its value is a credential. The name is read as a screen reads it. */
export function secretNamedKey(rawKey: string): boolean {
  const key = screenText(rawKey);
  if (SECRET_LONG.test(key)) return true;
  // a public key is no secret; its value must still be a typed shape, a key line the text rule reads
  if (/public/i.test(key)) return false;
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  if (words.some((w) => SECRET_SHORT.has(w))) return true;
  const flat = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  return /(?:key|pw|pwd|dsn|pass)$/.test(flat);
}

const PLAIN_KEY = /^[A-Za-z_][A-Za-z0-9_.\-/]{0,63}$/;
const K8S_STATES: ReadonlySet<string> = new Set([
  'CrashLoopBackOff',
  'ImagePullBackOff',
  'ErrImagePull',
  'ContainerCreating',
  'CreateContainerConfigError',
  'OOMKilled',
  'PodInitializing',
  'NotReady',
  'Completed',
  'Terminating',
  'Evicted',
]);
const PUNCT = /^[^\p{L}\p{N}]{1,3}$/u;
const HEX = /^[0-9a-f]{16,128}$/;
const STAMP =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const QUANTITY = /^[+-]?\d{1,12}(?:[.,]\d{1,9})?(?:[A-Za-z%]{1,3}|\/\d{1,12})?$/;
const LOWER_NAME = /^[a-z][a-z0-9._-]{0,62}$/;
const KIND_NAME = /^[a-z0-9][a-z0-9._-]{0,62}(?:\/[a-z0-9][a-z0-9._-]{0,62}){1,4}$/;
const USER_AT_HOST = /^[a-z][a-z0-9._-]{0,31}@[a-z0-9][a-z0-9.-]{0,62}$/;
const FLAG = /^(?:-[A-Za-z]|--[a-z][a-z0-9-]{1,30})$/;

/** A name as a key: plain characters, short words, hardly any digits, so a value used as a key is not echoed. */
function plainKey(key: string): boolean {
  return (
    PLAIN_KEY.test(key) &&
    (key.match(/\d/g) ?? []).length <= (/[a-z]/.test(key) && /[A-Z]/.test(key) ? 2 : 4) &&
    key.split(/[_./-]/).every((w) => w.length <= 24)
  );
}

/** Whether one whitespace-delimited token is a typed value: never a free-form string. */
export function isTypedToken(raw: string, depth = 0): boolean {
  const w = raw.replace(/^[("'“‘[{<]+/, '').replace(/[.,;:!?)"'”’\]}>]+$/, '');
  if (w === '') return true;
  if (PUNCT.test(w)) return true;
  if (isProseWord(w) || K8S_STATES.has(w)) return true;
  if (HEX.test(w) || STAMP.test(w) || QUANTITY.test(w)) return true;
  if (LOWER_NAME.test(w) || KIND_NAME.test(w) || FLAG.test(w) || USER_AT_HOST.test(w)) return true;
  if (isServerSecretReference(w) || envValueType(w) !== null || isPath(w)) return true;
  const eq = w.indexOf('=');
  if (eq > 0 && depth === 0) {
    const name = w.slice(0, eq);
    return (
      (FLAG.test(name) || PLAIN_KEY.test(name)) &&
      !secretNamedKey(name) &&
      isTypedToken(w.slice(eq + 1), depth + 1)
    );
  }
  return false;
}

const PUBLIC_KEY_LINE =
  /^((?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)|sk-ssh-ed25519@openssh\.com)(?:-cert-v01@openssh\.com)?) (AAAA[A-Za-z0-9+/]{40,}={0,3})(?: (.*))?$/;
const PEM_PUBLIC_EDGE = /^-----(?:BEGIN|END) (?:CERTIFICATE|PUBLIC KEY)-----$/;
const PEM_BODY = /^[A-Za-z0-9+/]{1,100}={0,3}$/;

const lineIsTyped = (line: string): boolean =>
  line.length <= LINE_MAX && line.split(/\s+/).every((t) => isTypedToken(t));

/** A host's text, line by line: a typed line stays, any other becomes one placeholder (adjacent ones share it). */
export function withheldText(raw: string, ctx: ReportContext): string {
  const out: string[] = [];
  let inPem = false;
  let gap = false;
  const keep = (line: string) => {
    out.push(line);
    gap = false;
  };
  const withhold = (reason: WithheldReason) => {
    if (!gap) out.push(withheldMark(ctx, reason));
    gap = true;
  };
  for (const original of screenText(raw).split('\n')) {
    const line = original.trimEnd();
    if (line.trim() === '') {
      keep(line);
      continue;
    }
    if (PEM_PUBLIC_EDGE.test(line.trim())) {
      inPem = line.includes('BEGIN');
      keep(line.trim());
      continue;
    }
    if (inPem && PEM_BODY.test(line.trim())) {
      keep(line.trim());
      continue;
    }
    const key = PUBLIC_KEY_LINE.exec(line.trim());
    if (key) {
      const comment = key[3];
      const readable = comment === undefined || lineIsTyped(comment);
      keep(
        `${key[1]} ${key[2]}${comment === undefined ? '' : ` ${readable ? comment : withheldMark(ctx)}`}`,
      );
      continue;
    }
    if (line.length > LINE_MAX) withhold('too long');
    else if (lineIsTyped(line)) keep(line);
    else withhold('unknown shape');
  }
  return out.join('\n');
}

/** An object a machine reported (before, after): every key read as a screen reads it, every leaf kept only in a typed shape. */
export function withheldObject<T>(value: T, ctx: ReportContext, depth = 0): T {
  if (typeof value === 'string') return withheldText(value, ctx) as T;
  if (value === null || typeof value !== 'object') return value;
  if (depth >= DEPTH_MAX) return withheldMark(ctx, 'too long') as T;
  if (Array.isArray(value)) return value.map((v) => withheldObject(v, ctx, depth + 1)) as T;
  const out: Record<string, unknown> = {};
  for (const [n, [rawKey, inner]] of Object.entries(value).entries()) {
    const key = screenText(rawKey);
    const shown = plainKey(key) ? key : `<key #${n}>`;
    const asRef = typeof inner === 'string' && isServerSecretReference(inner);
    out[shown] =
      secretNamedKey(key) && !asRef && inner !== null && inner !== undefined
        ? withheldMark(ctx, 'secret-named field')
        : withheldObject(inner, ctx, depth + 1);
  }
  return out as T;
}
