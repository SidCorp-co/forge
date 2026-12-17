// BC-8 over a whole order, table-driven. A judge's finding is a new ROW in one of these tables,
// never a regex per example; the replay fixture (secret-plants.fixture.json) keeps every plant refused.
//
//   credential-clients.ts   CLIENTS                  which command takes a password on which flag
//                           POSITIONAL_PASSWORDS     which subcommand takes one as an argument (`rabbitmqctl add_user u pw`)
//   secret-names.ts         SECRET_WORDS, GLUED_SECRET, SECRET_LAST_WORDS(_FOR_LITERALS),
//                           KEY_QUALIFIERS, NEGATING_WORDS     which variable names hold one, read by the words of the name
//   contracts servers.ts    SERVER_SETTING_WORDS     last words that make a name a SETTING (`PASSWORD_REQUIRE_SYMBOL`)
//                           SERVER_PATH_VALUED_NAMES names that hold a path (`PWD=/app`)
//                           SECRET_NAME_FRAGMENTS    names read inside free text
//                           SERVER_PARAM_SECRET_VALUE_RULES   value shapes: URL, flag, DSN, token prefix, JSON key
//                                                    pairs (JSON_SECRET_KEYS_*), prose (SECRET_WORDS_BY_LANGUAGE,
//                                                    JOINER_WORDS, JOINER_GLYPHS, QUALIFIER_WORDS)
//   here                    the two positional shapes `user:password@host` and `user/password@db`
//
// A command word counts only AT a command position: first word of a segment, after sudo/env/exec/
// nohup, after `--`, after `docker|kubectl exec <target>` or `docker run <image>`. A word inside a
// path argument (`cp -pr /var/lib/mysql /backup`) is no client.
//
// Honest limit: no rule set proves an arbitrary free-form command holds no secret. Not covered:
// a client missing from CLIENTS or STDIN_READERS; a password built by shell expansion or `$(...)`;
// a secret in a URL query of a client's own flag; a literal under a name no table lists
// (`DB_SALT`); and a password in prose that states it without a digit or symbol.

import {
  isServerPathAssignment,
  isServerSecretReference,
  NOT_A_PAIR_PASSWORD,
  secretRuleOfValue,
} from '@forge/contracts/servers';
import { registerKeyScreen } from '../lib/key-screen.js';
import { base, CLIENTS, type Client, REFERENCE_VALUE, secretHeader } from './credential-clients.js';
import { isSecretParamName } from './secret-names.js';

/**
 * The text as a screen reads it: format characters (zero-width, soft hyphen, bidi marks) removed,
 * every Unicode space a plain space, full-width and compatibility forms folded (NFKC). The ONE
 * normalisation: `DB_PASS<ZWSP>WORD` and `postgres:<ZWSP>//` read as what they spell.
 */
export function screenText(text: string): string {
  return text.replace(/\p{Cf}/gu, '').normalize('NFKC').replace(/\p{Zs}/gu, ' ');
}

/** `value` with every string and every object key passed through `screenText`. */
export function screened<T>(value: T): T {
  if (typeof value === 'string') return screenText(value) as T;
  if (Array.isArray(value)) return value.map(screened) as T;
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [screenText(k), screened(v)])) as T;
  return value;
}

/** Whether `name` is a variable that holds a secret and is not the `*_FILE`/`*_PATH` form that holds where one is. */
export function isSecretName(name: string): boolean {
  return !/_(?:FILE|PATH)$/i.test(name) && isSecretParamName(name, true);
}

/** A secret-named variable set to a literal (a `$REF` is a reference). */
export function isLiteralSecretAssignment(name: string, value: string): boolean {
  return (
    isSecretName(name) &&
    value.trim() !== '' &&
    !REFERENCE_VALUE.test(value.trim()) &&
    !isServerSecretReference(value.trim()) &&
    !isServerPathAssignment(name, value)
  );
}

const TOKEN_RE = /&&|\|\||[;&|\n]|(?:[^\s"';&|]+|"[^"]*"|'[^']*')+/g;
const OPERATOR_RE = /^(?:&&|\|\||[;&|\n])$/;

function unquote(t: string): string {
  return t.replace(/"([^"]*)"|'([^']*)'/g, (_m, a, b) => a ?? b ?? '');
}

/** The command segments of a line, each a list of words with quotes removed. */
interface Segment {
  words: string[];
  raw: string[];
  /** the operator that ended the segment before this one (`|`, `&&`, `;`) */
  after: string | null;
}
function segmentsOf(line: string): Segment[] {
  const out: Segment[] = [];
  let after: string | null = null;
  let cur: Segment = { words: [], raw: [], after };
  for (const raw of line.match(TOKEN_RE) ?? []) {
    if (OPERATOR_RE.test(raw)) {
      if (cur.words.length) out.push(cur);
      after = raw;
      cur = { words: [], raw: [], after };
    } else {
      cur.words.push(unquote(raw));
      cur.raw.push(raw);
    }
  }
  if (cur.words.length) out.push(cur);
  return out;
}

const WRAPPERS = new Set([
  'sudo',
  'env',
  'exec',
  'nohup',
  'time',
  'command',
  'nice',
  'ionice',
  'timeout',
  'stdbuf',
  'setsid',
  'xargs',
  'doas',
  'chroot',
]);
const WRAPPER_VALUE_FLAGS = new Set(['-u', '-g', '-n', '-s', '-k', '-C', '-h', '-p']);
const DOCKER_VALUE_OPTS = new Set([
  '-e',
  '-u',
  '-w',
  '-v',
  '-p',
  '-l',
  '-m',
  '-h',
  '-c',
  '--name',
  '--network',
  '--entrypoint',
  '--env',
  '--user',
  '--workdir',
  '--volume',
  '--publish',
  '--cpus',
  '--memory',
  '--restart',
  '--platform',
  '--label',
  '--env-file',
  '--mount',
  '--add-host',
]);

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** Indexes of `words` where a command begins. */
function commandStarts(words: readonly string[]): number[] {
  const starts: number[] = [];
  let i = 0;
  const skipPrefix = () => {
    for (;;) {
      while (i < words.length && ASSIGNMENT.test(words[i] as string)) i++;
      const w = words[i];
      if (w === undefined || !WRAPPERS.has(base(w))) return;
      const wrapper = base(w);
      i++;
      while (i < words.length) {
        const n = words[i] as string;
        if (n.startsWith('-')) {
          i += wrapper === 'sudo' && WRAPPER_VALUE_FLAGS.has(n) ? 2 : 1;
        } else if (ASSIGNMENT.test(n) && wrapper === 'env') i++;
        else if (wrapper === 'timeout' && /^\d/.test(n)) i++;
        else break;
      }
    }
  };
  skipPrefix();
  if (i >= words.length) return starts;
  starts.push(i);
  const head = base(words[i] as string);
  if (['docker', 'podman', 'nerdctl', 'kubectl', 'oc'].includes(head)) {
    const j = words.findIndex(
      (w, k) => k > i && (w === 'exec' || (w === 'run' && head !== 'kubectl')),
    );
    if (j > 0) {
      if (head === 'kubectl' || head === 'oc') {
        const dd = words.indexOf('--', j);
        if (dd >= 0) starts.push(dd + 1);
      } else {
        let k = j + 1;
        while (k < words.length) {
          const w = words[k] as string;
          if (!w.startsWith('-')) break;
          k += DOCKER_VALUE_OPTS.has(w) ? 2 : 1;
        }
        starts.push(k + 1);
      }
    }
  }
  const dd = words.indexOf('--');
  if (dd >= 0 && !starts.includes(dd + 1)) starts.push(dd + 1);
  return starts.filter((s) => s < words.length);
}

const clientOf = (word: string, args: readonly string[]): Client | null =>
  CLIENTS.find(
    (c) => c.words.includes(base(word)) && (!c.needs || args.slice(0, 4).includes(c.needs)),
  ) ?? null;

const literal = (v: string | undefined): v is string =>
  v !== undefined && v !== '' && !REFERENCE_VALUE.test(v);

/** The first token among `args` that is a password for `client`, or null. */
function passwordIn(client: Client, word: string, args: readonly string[]): boolean {
  if (client.custom?.(word, args)) return true;
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (client.positional && /^[^\s/@$-][^\s/@]*\/[^\s@$]+(?:@\S*)?$/.test(a) && !a.startsWith('.'))
      return true;
    for (const f of client.flags) {
      let value: string | undefined;
      const glue =
        f.short && a.startsWith(f.short) && a.length > f.short.length && !a.startsWith('--');
      const eq = f.long && a.startsWith(`${f.long}=`);
      if (f.takes === 'glued') {
        if (glue) value = a.slice(f.short?.length);
      } else {
        if (a === f.short || a === f.long) {
          const n = args[i + 1];
          value = n !== undefined && !n.startsWith('-') ? n : undefined;
        } else if (glue && f.takes !== 'next') value = a.slice(f.short?.length);
        else if (eq) value = a.slice((f.long?.length ?? 0) + 1);
      }
      if (value === undefined || !literal(value)) continue;
      if (f.value && !f.value.test(value)) continue;
      if (f.takes === 'header' && !secretHeader(value)) continue;
      if (f.takes === 'user:pw' && !/^[^:]*:(?!["']?\$)\S+$/.test(value)) continue;
      if (f.takes === 'user,pw' && !/^[^,]+,(?!\$)\S+$/.test(value)) continue;
      if (f.takes === 'user%pw' && !/^[^%]+%(?!\$)\S+$/.test(value)) continue;
      return true;
    }
  }
  return false;
}

/** `IDENTIFIED BY 'literal'` (MySQL, Oracle, MariaDB): the statement that sets a password; a `$ref` or `?` placeholder is none. */
const SQL_PASSWORD = /\bIDENTIFIED\s+(?:WITH\s+\w+\s+)?BY\s+(?:RANDOM\s+)?['"](?![$?])[^'"]+['"]/i;

const HEREDOC = /<<-?\s*['"]?[A-Za-z_]/;

/** A client's own password flag given with no value: it prompts, and the order then feeds the prompt. */
function promptsFor(client: Client, args: readonly string[]): boolean {
  return client.flags.some(
    (f) =>
      f.takes !== 'header' &&
      f.takes !== 'user:pw' &&
      args.some(
        (a) => (f.short !== undefined && a === f.short) || (f.long !== undefined && a === f.long),
      ),
  );
}

/** Commands that read a password on standard input, and the flag that makes them do it. */
const STDIN_READERS: readonly { words: readonly string[]; needs?: string; flag?: RegExp }[] = [
  { words: ['docker', 'podman', 'nerdctl'], needs: 'login', flag: /^--password-stdin$/ },
  // reached only when the order feeds it (a here-string, here-doc or pipe): `passwd root <<< X` is a password with no flag
  { words: ['passwd'] },
  { words: ['htpasswd'], flag: /^-[A-Za-z]*i/ },
  { words: ['chpasswd'] },
  { words: ['kinit'] },
];

/** `sudo -S` / `sudo --stdin`, or a STDIN_READERS command with its flag, whose command word is at `start`. */
function readsPasswordFromStdin(words: readonly string[], start: number): boolean {
  const first = words.findIndex((w) => !ASSIGNMENT.test(w));
  if (first >= 0 && base(words[first] as string) === 'sudo') {
    for (const w of words.slice(first + 1, start)) {
      if (w === '--stdin' || /^-[A-Za-z]*S/.test(w)) return true;
    }
  }
  const head = base(words[start] as string);
  const args = words.slice(start + 1);
  return STDIN_READERS.some(
    (r) =>
      r.words.includes(head) &&
      (!r.needs || args.slice(0, 4).includes(r.needs)) &&
      (!r.flag || args.some((a) => (r.flag as RegExp).test(a))),
  );
}

/** Whether a literal is fed to segment `at`: piped from `echo`/`printf`, a here-string, or a here-doc. */
function literalFed(segs: readonly Segment[], at: number, heredoc: boolean): boolean {
  const seg = segs[at] as Segment;
  if (heredoc) return true;
  const here = seg.words.indexOf('<<<');
  if (here >= 0 && literal(seg.words[here + 1])) return true;
  const prev = segs[at - 1];
  if (seg.after !== '|' || !prev) return false;
  const [s] = commandStarts(prev.words);
  if (s === undefined || !['echo', 'printf'].includes(base(prev.words[s] as string))) return false;
  return prev.words
    .slice(s + 1)
    .some((w) => !w.startsWith('-') && !w.startsWith('%') && literal(w));
}

/** Commands that SET a password from what they read: anything piped or here-stringed into one is the password. */
const SETS_PASSWORD = new Set(['passwd', 'chpasswd']);

/**
 * Whether the segment piped into `at` is any producer given a literal (`yes X |`, `cat <<< X |`,
 * `echo X |`); an argument that is a path or a reference names where a secret stays.
 */
function producerGivesLiteral(segs: readonly Segment[], at: number): boolean {
  const prev = segs[at - 1];
  if ((segs[at] as Segment).after !== '|' || !prev) return false;
  if (prev.words.includes('<<<')) return true;
  const [s] = commandStarts(prev.words);
  if (s === undefined) return false;
  return prev.words
    .slice(s + 1)
    .some((w) => !w.startsWith('-') && !w.startsWith('%') && !w.includes('/') && literal(w));
}

/** `user:password@host` without a scheme; an image pinned by digest (`app:v1@sha256:…`) is not one. */
const BARE_URL_PASSWORD = /(?<![\w./@-])[A-Za-z][\w.-]*:[^\s:@/'"$]+@(?!sha\d+:)[\w.[-]/;

export interface CredentialHit {
  where: string;
  rule: string;
}

interface Leaf {
  where: string;
  text: string;
  /** the array this leaf belongs to, joined, and its path */
  key?: string | undefined;
  /** one word of a longer argument array: its command is the joined array, not this word alone */
  bareArg?: boolean;
}

function walk(
  value: unknown,
  path: string,
  key: string | undefined,
  leaves: Leaf[],
  arrays: { where: string; text: string }[],
  inArray = false,
): void {
  if (typeof value === 'string')
    leaves.push({ where: path || '/', text: value, key, bareArg: inArray && !/\s/.test(value) });
  else if (Array.isArray(value)) {
    const strings = value.filter((x): x is string => typeof x === 'string');
    if (strings.length > 1)
      arrays.push({
        where: path || '/',
        text: strings.map((s) => (/\s/.test(s) ? `"${s}"` : s)).join(' '),
      });
    for (const [i, item] of value.entries())
      walk(item, `${path}/${i}`, key, leaves, arrays, strings.length > 1);
  } else if (value !== null && typeof value === 'object')
    for (const [n, [k, inner]] of Object.entries(value).entries())
      walk(inner, `${path}/${keyStep(k, n)}`, k, leaves, arrays);
}

/** The first credential a client table, a name rule or a positional shape finds in the order, judged over all its strings together. */
export function credentialIn(raw: unknown, path = ''): CredentialHit | null {
  const value = screened(raw);
  const leaves: Leaf[] = [];
  const arrays: { where: string; text: string }[] = [];
  walk(value, path, undefined, leaves, arrays);

  // a name rule: an object key says the value is a secret
  const named = namedLiteralIn(value, path);
  if (named) return named;

  const lines = [
    ...leaves.filter((l) => !l.bareArg).map((l) => ({ where: l.where, text: l.text })),
    ...arrays,
  ];
  const present = new Map<Client, true>();
  const visit = (text: string, where: string, depth: number): CredentialHit | null => {
    const segs = segmentsOf(text);
    const heredoc = HEREDOC.test(text);
    if (SQL_PASSWORD.test(text)) return { where, rule: 'password in an SQL statement' };
    for (const [at, seg] of segs.entries()) {
      const fed = literalFed(segs, at, heredoc);
      for (const w of seg.words) {
        const m = ASSIGNMENT.exec(w);
        if (m && isLiteralSecretAssignment(w.slice(0, m[0].length - 1), w.slice(m[0].length)))
          return { where, rule: 'secret assignment' };
      }
      for (const s of commandStarts(seg.words)) {
        const args = seg.words.slice(s + 1);
        const client = clientOf(seg.words[s] as string, args);
        if (client) {
          present.set(client, true);
          if (passwordIn(client, seg.words[s] as string, args)) return { where, rule: client.rule };
          if (fed && promptsFor(client, args)) return { where, rule: 'password fed to a prompt' };
        }
        const setsPassword = SETS_PASSWORD.has(base(seg.words[s] as string));
        if (
          (fed || (setsPassword && producerGivesLiteral(segs, at))) &&
          readsPasswordFromStdin(seg.words, s)
        ) {
          return { where, rule: 'password piped to standard input' };
        }
      }
      // free text is a command line too: a client named anywhere in a sentence ("run mysql -uroot -pX first") is read with the same flag rules
      const starts = commandStarts(seg.words);
      for (const [i, word] of seg.words.entries()) {
        if (starts.includes(i)) continue;
        const args = seg.words.slice(i + 1);
        const client = clientOf(word, args);
        if (client && passwordIn(client, word, args)) return { where, rule: client.rule };
      }
      if (depth < 3)
        for (const w of seg.words) {
          if (/\s/.test(w)) {
            const inner = visit(w, where, depth + 1);
            if (inner) return inner;
          }
        }
    }
    return null;
  };
  for (const l of lines) {
    const hit = visit(l.text, l.where, 0);
    if (hit) return hit;
  }
  // after the client tables, so a client's own rule names it first: an argument array is one command: the value rules (an inline password flag, a prose secret) read
  // its words joined, which no single word shows
  for (const a of arrays) {
    const rule = secretRuleOfValue(a.text);
    if (rule) return { where: a.where, rule };
  }
  for (const l of leaves) {
    if (BARE_URL_PASSWORD.test(l.text)) return { where: l.where, rule: 'user:password@host' };
  }
  // arguments given apart from their command: a flag-leading value beside a client's command word,
  // or under a name that says which client it is for (`MYSQL_OPTS`)
  for (const l of leaves) {
    const words = segmentsOf(l.text).flatMap((s) => s.words);
    const flagLeading = /^\s*-/.test(l.text);
    const hinted = l.key ? hintedClient(l.key) : null;
    if (hinted && passwordIn(hinted, '', words)) return { where: l.where, rule: hinted.rule };
    if (!flagLeading) continue;
    for (const c of present.keys())
      if (passwordIn(c, c.words[0] ?? '', words)) return { where: l.where, rule: c.rule };
  }
  return null;
}

function hintedClient(key: string): Client | null {
  const parts = key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/);
  return CLIENTS.find((c) => c.names.some((n) => parts.includes(n))) ?? null;
}

const CREDENTIAL_PAIR_NAME_WORDS = new Set([
  'login',
  'logins',
  'creds',
  'cred',
  'credential',
  'credentials',
  'account',
  'auth',
  'basic',
]);

/** The userinfo-style pair `name/Secret123` or `name:Secret123`: a name, one separator, a value mixing upper and lower case with a digit. */
const USER_PASSWORD_PAIR = new RegExp(
  `^[A-Za-z][\\w.-]{0,30}\\s*[/:]\\s*${NOT_A_PAIR_PASSWORD}(?=[A-Za-z0-9!@#%^&*+=]*[a-z])(?=[A-Za-z0-9!@#%^&*+=]*[A-Z])(?=[A-Za-z0-9!@#%^&*+=]*[0-9])[A-Za-z0-9!@#%^&*+=]{6,}$`,
);

function isCredentialPairName(key: string): boolean {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .some((w) => CREDENTIAL_PAIR_NAME_WORDS.has(w));
}

function namedLiteralIn(value: unknown, path: string): CredentialHit | null {
  if (Array.isArray(value)) {
    for (const [i, item] of value.entries()) {
      const hit = namedLiteralIn(item, `${path}/${i}`);
      if (hit) return hit;
    }
    return null;
  }
  if (value === null || typeof value !== 'object') return null;
  for (const [n, [k, inner]] of Object.entries(value).entries()) {
    const step = keyStep(k, n);
    if (typeof inner === 'string' && isLiteralSecretAssignment(k, inner))
      return { where: `${path}/${step}`, rule: 'secret-named variable set to a literal' };
    if (
      typeof inner === 'string' &&
      isCredentialPairName(k) &&
      USER_PASSWORD_PAIR.test(inner.trim())
    )
      return { where: `${path}/${step}`, rule: 'user and password pair' };
    const hit = namedLiteralIn(inner, `${path}/${step}`);
    if (hit) return hit;
  }
  return null;
}

/**
 * The rule an object KEY breaks when read as text (a key is text: `DATABASE_URL=postgres://app:X@db`,
 * `creds admin/X` are keys too); null for a name. The same screens a value gets.
 */
export function keyCredentialRule(raw: string): string | null {
  const key = screenText(raw);
  const rule = secretRuleOfValue(key) ?? credentialIn(key)?.rule;
  if (rule) return rule;
  // "creds admin/X": a credential-naming word, then the pair, inside one key
  const words = key.trim().split(/\s+/);
  const paired = words.some(
    (w, i) =>
      i > 0 &&
      isCredentialPairName(words[i - 1] as string) &&
      USER_PASSWORD_PAIR.test(words.slice(i).join(' ')),
  );
  return paired ? 'user and password pair' : null;
}

const KEY_NAME_SHAPE = /^[A-Za-z_][\w.-]{0,63}$/;

/**
 * A key as it appears in a refusal path: its name when it is a plain name no screen flags, else a
 * stable placeholder, so a refusal never echoes the text it refused.
 */
export function keyStep(key: string, index: number): string {
  return KEY_NAME_SHAPE.test(key) && !keyCredentialRule(key) ? key : `<key #${index}>`;
}

/** The first object key, at any depth, that is itself a credential: its path (placeholders for flagged keys) and the rule. */
export function credentialKeyIn(value: unknown, path = ''): CredentialHit | null {
  return credentialKeyWalk(screened(value), path);
}

function credentialKeyWalk(value: unknown, path: string): CredentialHit | null {
  if (Array.isArray(value)) {
    for (const [i, item] of value.entries()) {
      const hit = credentialKeyWalk(item, `${path}/${i}`);
      if (hit) return hit;
    }
    return null;
  }
  if (value === null || typeof value !== 'object') return null;
  for (const [n, [k, inner]] of Object.entries(value).entries()) {
    const rule = keyCredentialRule(k);
    if (rule) return { where: `${path}/<key #${n}>`, rule };
    const hit = credentialKeyWalk(inner, `${path}/${keyStep(k, n)}`);
    if (hit) return hit;
  }
  return null;
}

// the request validator names keys in its refusals and may not import this module: it asks through the registry
registerKeyScreen((key) => keyCredentialRule(key) !== null);
