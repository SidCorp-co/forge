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

import {
  isServerDeployTag,
  isServerSecretReference,
  SERVER_COMMAND_LIMITS,
} from '@forge/contracts/servers';
import { scrubLogText } from '@forge/observability';
import { base } from './exec-denylist.js';
import { IMAGE_KEYS, IMAGE_MAP_KEYS, isImageIdentity } from './image-identity.js';
import { envValueType, isPath, isSecretNamed } from './order-values.js';
import { outputRuleOf } from './output-mask.js';
import { isProseWord, NOTE_MAX } from './prose-words.js';

export { isSecretNamed };

import { screenText } from './screen-text.js';

/** Where a withheld value was: a placeholder names it by (kind, action) and field, never by the value. */
export interface ReportContext {
  kind?: string | undefined;
  action?: string | undefined;
  field: string;
  /** Read the text as a log is read (ordinary lines whole, a credential-shaped line masked). */
  as?: 'log' | undefined;
}

const LINE_MAX = 2 * NOTE_MAX;
const DEPTH_MAX = 8;

export type WithheldReason =
  | 'unknown shape'
  | 'secret-named field'
  | 'too long'
  | 'secret-shaped'
  | 'not an image reference';

/** The placeholder; it is itself made of typed tokens, so storing and serving it twice changes nothing. */
export function withheldMark(ctx: ReportContext, reason: WithheldReason = 'unknown shape'): string {
  const who = [ctx.kind, ctx.action]
    .filter((w): w is string => Boolean(w) && /^[a-z][a-z0-9_]{0,23}$/.test(w as string))
    .join(' ');
  return `[withheld: ${who ? `${who} ` : ''}${ctx.field}, ${reason}]`;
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
const COOLIFY_STATUS =
  /^(?:running|starting|restarting|created|paused|exited|dead|degraded|removing)(?::(?:healthy|unhealthy|starting|unknown|excluded)){1,2}$/;
const PUNCT = /^[^\p{L}\p{N}]{1,3}$/u;
const HEX = /^[0-9a-f]{16,128}$/;
const STAMP =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const QUANTITY = /^[+-]?\d{1,12}(?:[.,]\d{1,9})?(?:[A-Za-z%]{1,3}|\/\d{1,12})?$/;
const LOWER_NAME = /^[a-z][a-z0-9._-]{0,62}$/;
const KIND_NAME = /^[a-z0-9][a-z0-9._-]{0,62}(?:\/[a-z0-9][a-z0-9._-]{0,62}){1,4}$/;
const USER_AT_HOST = /^[a-z][a-z0-9._-]{0,31}@[a-z0-9][a-z0-9.-]{0,62}$/;
// an environment variable's NAME and an image digest name a thing and hold no value (ISS-1960)
const ENV_NAME = /^[A-Z][A-Z0-9_]{1,63}$/;
const DIGEST = /^(?:sha256|sha512):[0-9a-f]{12,128}$/;
const COMMIT_TAGGED = /^[a-z0-9][a-z0-9._/-]{0,127}:[0-9a-f]{32,128}$/;
const FLAG = /^(?:-[A-Za-z]|--[a-z][a-z0-9-]{1,30})$/;
// a grant's id and a credential's opaque handle name a record, never hold a value (ISS-1960)
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// the broker relay's own refusal codes, which a `broker_denied` history row names (ISS-1964)
const BROKER_CODE = /^AGENT_BROKER_[A-Z]{2,12}(?:_[A-Z]{2,12}){0,3}$/;
const HANDLE = /^forge_(?:at|ro)_[0-9a-f]{8,16}$/;

// A backup or dump file named by its own time (`db-2026-12-18T23:00:00Z.sql.gz`, `dump-20261218T230000Z`):
// lower-case words around ONE stamp, whose `T` and `Z` are capitals. The words are lower-case only, so a
// generated value with a stamp in it is no such name (ISS-1960).
const STAMPED_BASE =
  /^(?:[a-z][a-z0-9_-]{0,40}[-_.])?\d{4}-?\d{2}-?\d{2}(?:[T_-]\d{2}[:-]?\d{2}(?:[:-]?\d{2})?(?:[.-]\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?(?:[-_.][a-z0-9][a-z0-9_.-]{0,40})?$/;
const STAMPED_DIR = /^\/?(?:[a-z0-9._-]+\/)*[a-z0-9._-]+$/;
function isStampedName(w: string): boolean {
  const i = w.lastIndexOf('/');
  const dir = i > 0 ? w.slice(0, i) : '';
  return (dir === '' || STAMPED_DIR.test(dir)) && STAMPED_BASE.test(w.slice(i + 1));
}

// An image reference whose tag is the registry's own tag grammar (`ghcr.io/org/app:V1.2.3`, `app:Release_7`):
// a namespaced or dotted repository, a tag that is no one long generated run, and nothing the scrubber redacts.
const IMAGE_TAG_REF =
  /^((?:[a-z0-9][a-z0-9.-]{0,253}(?::[0-9]{1,5})?\/)?[a-z0-9][a-z0-9._-]{0,127}(?:\/[a-z0-9][a-z0-9._-]{0,127}){0,5}):([A-Za-z0-9_][A-Za-z0-9_.-]{0,127})(?:@sha256:[a-f0-9]{64})?$/;
function isImageTagRef(w: string): boolean {
  const m = IMAGE_TAG_REF.exec(w);
  const repo = m?.[1];
  const tag = m?.[2];
  if (repo === undefined || tag === undefined) return false;
  const generated =
    tag.length >= 12 &&
    /^[A-Za-z0-9]+$/.test(tag) &&
    /[a-z]/.test(tag) &&
    /[A-Z]/.test(tag) &&
    /\d/.test(tag);
  return (
    /[/.]/.test(repo) &&
    isServerDeployTag(tag) &&
    !generated &&
    !CREDENTIAL_TAG.test(tag) &&
    scrubLogText(w) === w
  );
}
const CREDENTIAL_TAG = /password|passwd|passphrase|secret|token|credential/i;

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
  if (DIGEST.test(w) || COMMIT_TAGGED.test(w) || (ENV_NAME.test(w) && plainKey(w))) return true;
  if (isProseWord(w) || K8S_STATES.has(w) || COOLIFY_STATUS.test(w)) return true;
  if (
    HEX.test(w) ||
    STAMP.test(w) ||
    QUANTITY.test(w) ||
    UUID.test(w) ||
    HANDLE.test(w) ||
    BROKER_CODE.test(w) ||
    isStampedName(w) ||
    isImageTagRef(w)
  )
    return true;
  if (LOWER_NAME.test(w) || KIND_NAME.test(w) || FLAG.test(w) || USER_AT_HOST.test(w)) return true;
  if (isServerSecretReference(w) || envValueType(w) !== null || isPath(w)) return true;
  const eq = w.indexOf('=');
  if (eq > 0 && depth === 0) {
    const name = w.slice(0, eq);
    return (
      (FLAG.test(name) || PLAIN_KEY.test(name)) &&
      !isSecretNamed(name) &&
      isTypedToken(w.slice(eq + 1), depth + 1)
    );
  }
  return false;
}

const PUBLIC_KEY_LINE =
  /^((?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)|sk-ssh-ed25519@openssh\.com)(?:-cert-v01@openssh\.com)?) (AAAA[A-Za-z0-9+/]{40,}={0,3})(?: (.*))?$/;
const PEM_PUBLIC_EDGE = /^-----(?:BEGIN|END) (?:CERTIFICATE|PUBLIC KEY)-----$/;
const PEM_BODY = /^[A-Za-z0-9+/]{1,100}={0,3}$/;

/**
 * An approver's note is prose a person wrote, at most NOTE_MAX characters, already refused at the
 * door when it held a secret: its words may also join typed words with a slash or a plus (deploy/logs,
 * c11/c26) and wear backticks. A value (an assignment, a URL, a mixed-case token with digits) is no
 * such word. Only the `note` field reads so; the same prose in any other field stays typed-only.
 */
function isNoteToken(raw: string): boolean {
  const w = raw.replace(/^[`("'“‘]+/, '').replace(/[`.,;:!?)"'”’]+$/, '');
  return w.split(/[/+&|]/).every((part) => part === '' || isProseWord(part) || isTypedToken(part));
}

/** The reads whose result is a machine's own log or event stream, or the rows of a typed data read: read as a log is, line by line. A status or metrics result stays typed-only (its words are few and fixed). */
const LOG_ACTIONS: ReadonlySet<string> = new Set([
  'logs',
  'events',
  'broker_logs',
  'read',
  'data_read',
  'exec',
]);
const LOG_LINE_MAX = 4000;

/** Whether a field is a log read's text: ordinary lines there are shown whole, and only a line that looks like it holds a credential is masked. */
export const isLogText = (ctx?: ReportContext): boolean =>
  ctx?.as === 'log' ||
  (ctx?.field === 'result' && ctx.action !== undefined && LOG_ACTIONS.has(ctx.action));

/** A flag that carries a credential in a command line: `-pValue` (mysql), `--password value`, `--token=value`. */
const CREDENTIAL_FLAG =
  /(?:^|[\s=])(?:MYSQL_PWD=\S+|-p[^\s=]{4,}|--(?:password|passwd|pass|pwd|token|secret|api-?key|auth)(?:=|\s+)\S+)/i;

const CREDENTIAL_WORD = /password|passwd|passphrase|secret|token|credential|\bpw\b|\bpass\b/i;

/** A word that reads as a generated value: letters of both cases and a digit, eight characters or more, in no typed shape. */
function randomLooking(raw: string): boolean {
  const w = raw.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
  return (
    w.length >= 8 &&
    /[a-z]/.test(w) &&
    /[A-Z]/.test(w) &&
    /\d/.test(w) &&
    /^[A-Za-z0-9_+=-]+$/.test(w) &&
    !isTypedToken(w)
  );
}

/** A line that names a credential beside a value-shaped word, or holds a generated-looking value, is read as holding one. */
function proseCredential(line: string): boolean {
  const words = line.split(/\s+/);
  if (words.some(randomLooking)) return true;
  return (
    CREDENTIAL_WORD.test(line) &&
    words.some((t) => {
      const w = t.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '');
      return w.length >= 6 && /[A-Za-z]/.test(w) && /\d/.test(w) && !isTypedToken(w);
    })
  );
}

/** A credential-named assignment (`DB_PASSWORD=value`, `token: value`, `pass=value`) whose value is no secret:// reference, found at any depth of a value. */
function secretAssignment(line: string): boolean {
  if (CREDENTIAL_FLAG.test(line)) return true;
  const re = /([A-Za-z_][A-Za-z0-9_.-]{0,63})\s*[=:]\s*("[^"]*"|'[^']*'|\S+)/g;
  for (let m = re.exec(line); m; m = re.exec(line)) {
    const value = (m[2] ?? '').replace(/^["']|["']$/g, '');
    if (
      isSecretNamed(m[1] ?? '') &&
      value !== '' &&
      !isServerSecretReference(value) &&
      !/^[A-Za-z]{1,23}$/.test(value)
    ) {
      return true;
    }
    // the value may itself be an assignment (`PW2=pass=value`): read from just after the name
    re.lastIndex = m.index + (m[1]?.length ?? 1);
  }
  return false;
}

export const logValueHoldsSecret = (value: string): boolean =>
  outputRuleOf(value) !== null || secretAssignment(value) || proseCredential(value);

function jsonLogLine(line: string, ctx: ReportContext): string | null {
  const text = line.trim();
  if (!text.startsWith('{') || !text.endsWith('}')) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  let masked = false;
  let plain = true;
  const walk = (v: unknown, named: boolean): unknown => {
    if (typeof v === 'string') {
      const hidden = named ? v !== '' && !isServerSecretReference(v) : logValueHoldsSecret(v);
      masked ||= hidden;
      return hidden ? withheldMark(ctx, named ? 'secret-named field' : 'secret-shaped') : v;
    }
    if (Array.isArray(v)) return v.map((x) => walk(x, named));
    if (v === null || typeof v !== 'object') {
      masked ||= named && v !== null;
      return named && v !== null ? withheldMark(ctx, 'secret-named field') : v;
    }
    const out: Record<string, unknown> = {};
    for (const [k, inner] of Object.entries(v)) {
      plain &&= plainKey(k) && !randomLooking(k);
      out[k] = walk(inner, named || isSecretNamed(k));
    }
    return out;
  };
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const shown = walk(parsed, false);
  if (!plain) return null;
  return masked ? JSON.stringify(shown) : line;
}

const lineIsTyped = (line: string, ctx?: ReportContext): boolean =>
  line.length <= (ctx?.field === 'note' ? NOTE_MAX : LINE_MAX) &&
  line.split(/\s+/).every((t) => isTypedToken(t) || (ctx?.field === 'note' && isNoteToken(t)));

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
    if (isLogText(ctx)) {
      const json = line.length > LOG_LINE_MAX ? null : jsonLogLine(line, ctx);
      if (json !== null) keep(json);
      else if (line.length > LOG_LINE_MAX) withhold('too long');
      else if (logValueHoldsSecret(line)) withhold('secret-shaped');
      else keep(line);
    } else if (line.length > LINE_MAX) withhold('too long');
    else if (lineIsTyped(line, ctx)) keep(line);
    else withhold('unknown shape');
  }
  return out.join('\n');
}

/**
 * The image tag an order deploys (`version`): the registry's tag grammar is a typed shape of its own
 * (148.0.7778.97, 2024-12-01.3, release_7), so the approver and the history read it whole. The door
 * already refused `latest`, a long or spaced tag; a value the shared scrubber would redact stays withheld.
 */
function isDeployTagValue(key: string, value: unknown): value is string {
  return key === 'version' && isServerDeployTag(value) && scrubLogText(value) === value;
}

/** The keys an argument vector rides in; one no word of which holds a credential is shown whole. */
const ARGV_KEYS: ReadonlySet<string> = new Set(['argv', 'command', 'args']);

const argvShown = (argv: unknown[]): boolean =>
  argv.length > 0 &&
  argv.every((w) => typeof w === 'string') &&
  argvCredential(argv as string[]) === null;

const PASSWORD_NEXT = /^(?:-[pPwkN]|--pass(?:word)?|-passout|-passin)$/;

export function argvCredential(raw: readonly string[]): { index: number; rule: string } | null {
  const argv = raw.map((w) =>
    /^-[pP]\d{1,5}(?::\d{1,5})?(?:\/(?:tcp|udp))?$/.test(w)
      ? '--publish'
      : screenText(w).replace(/\$\{?[A-Za-z_][A-Za-z0-9_]*\}?/g, 'envref'),
  );
  const head = base(argv[0] ?? '');
  for (const [index, word] of argv.entries()) {
    const prev = index > 0 ? (argv[index - 1] as string) : '';
    const flagged = prev.startsWith('-') && !prev.includes('=') && !word.startsWith('-');
    const rule = isServerSecretReference(word)
      ? null
      : logValueHoldsSecret(word)
        ? 'a secret-shaped value'
        : flagged && !isServerSecretReference(word) && logValueHoldsSecret(`${prev} ${word}`)
          ? 'the value of a credential flag'
          : flagged &&
              PASSWORD_NEXT.test(prev) &&
              /[A-Za-z]/.test(word) &&
              /\d/.test(word) &&
              !/\.[A-Za-z0-9]{1,5}$|\//.test(word)
            ? 'a password after its flag'
            : /^-p\d{6,}$/.test(word) || /^-p(?=.*[A-Za-z])(?=.*[^a-z]).{4,}$/.test(word)
              ? 'a password glued to -p'
              : ((prev === '-u' || prev === '--user') && word.includes(':')) ||
                  /^--user=[^:]+:./.test(word)
                ? 'a user:password pair'
                : head === 'redis-cli' && prev === '-a'
                  ? 'a redis password'
                  : null;
    if (rule) return { index, rule };
  }
  return null;
}

function reportedImage(value: unknown, ctx: ReportContext, depth: number): unknown {
  if (typeof value !== 'string') return withheldObject(value, ctx, depth);
  return isImageIdentity(value) ? value : withheldMark(ctx, 'not an image reference');
}

function reportedImages(value: unknown, ctx: ReportContext, depth: number): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return reportedImage(value, ctx, depth);
  }
  return Object.fromEntries(
    Object.entries(value).map(([rawName, ref], n) => {
      const name = screenText(rawName);
      return [plainKey(name) ? name : `<key #${n}>`, reportedImage(ref, ctx, depth + 1)];
    }),
  );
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
    if (ARGV_KEYS.has(key) && Array.isArray(inner) && argvShown(inner)) {
      out[shown] = inner;
      continue;
    }
    // a workload's commands, container by container (a before / after snapshot of set_command): each
    // argv the client rows pass is shown whole, any other value stays under the typed-shape rule
    if (
      key === 'commands' &&
      inner !== null &&
      typeof inner === 'object' &&
      !Array.isArray(inner)
    ) {
      const kept: Record<string, unknown> = {};
      for (const [m, [rawName, argv]] of Object.entries(inner).entries()) {
        const name = screenText(rawName);
        kept[plainKey(name) ? name : `<key #${m}>`] =
          Array.isArray(argv) && argvShown(argv) ? argv : withheldObject(argv, ctx, depth + 2);
      }
      out[shown] = kept;
      continue;
    }
    if (IMAGE_MAP_KEYS.has(key)) {
      out[shown] = reportedImages(inner, ctx, depth + 1);
      continue;
    }
    if (IMAGE_KEYS.has(key) && typeof inner === 'string') {
      out[shown] = reportedImage(inner, ctx, depth + 1);
      continue;
    }
    const asRef = typeof inner === 'string' && isServerSecretReference(inner);
    out[shown] =
      isSecretNamed(key) && !asRef && inner !== null && inner !== undefined
        ? withheldMark(ctx, 'secret-named field')
        : isDeployTagValue(key, inner)
          ? inner
          : withheldObject(inner, ctx, depth + 1);
  }
  return out as T;
}

export function fittedObject(
  value: Record<string, unknown>,
  ctx: ReportContext,
  max: number = SERVER_COMMAND_LIMITS.paramsBytes,
): Record<string, unknown> {
  const out = { ...value };
  const size = (v: unknown) => JSON.stringify(v)?.length ?? 0;
  const longest = Object.keys(out).sort((a, b) => size(out[b]) - size(out[a]));
  for (const key of longest) {
    if (size(out) <= max) return out;
    out[key] = withheldMark({ ...ctx, field: `${ctx.field}.${key}` }, 'too long');
  }
  return size(out) <= max ? out : { withheld: withheldMark(ctx, 'too long') };
}

const FAILURE_CODE =
  /^((?:AGENT|SERVER)_[A-Z0-9]{2,24}(?:_[A-Z0-9]{2,24}){0,6})\b[:\s-]*([\s\S]*)$/;
const FAILURE_DETAIL_MAX = 1000;

/**
 * What a FAILED order reports (ISS-1960): the agent's reason is a known `AGENT_*` / `SERVER_*` code
 * and a bounded detail, so it reads `<CODE>: <detail>`. The detail is read as a log line is: whole
 * unless it looks like it holds a credential, then masked as a whole with the code left visible. Any
 * other failure text stays under the typed-shape rule.
 */
export function withheldFailure(raw: string, ctx: ReportContext): string {
  const m = FAILURE_CODE.exec(screenText(raw).trim());
  if (!m) return withheldText(raw, ctx);
  const code = m[1] as string;
  const detail = (m[2] ?? '').trim();
  if (detail === '') return code;
  const shown =
    detail.length > FAILURE_DETAIL_MAX
      ? withheldMark(ctx, 'too long')
      : withheldText(detail, { ...ctx, as: 'log' });
  return `${code}: ${shown}`;
}

/** The row's `before` where the machine reported none (ISS-2095 c2): why it is unknown, never a bare null. */
export function beforeUnread(action: string): { unread: string } {
  return {
    unread: `the machine's report of \`${action}\` carried no \`before\`, so what stood before it ran was not read`,
  };
}

/** A stored `before` as shown: core's own unread reason for this action as written, any other
 * value under the typed-shape rule (a machine's report was withheld at its write, so it cannot
 * match core's sentence by sending it). */
export function shownBefore<T>(before: T, ctx: ReportContext): T | { unread: string } {
  const own = beforeUnread(ctx.action ?? '');
  const o = before as Record<string, unknown> | null;
  if (o && typeof o === 'object' && Object.keys(o).length === 1 && o.unread === own.unread) return own;
  return withheldObject(before, ctx);
}
