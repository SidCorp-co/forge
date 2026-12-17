// BC-8 over a whole order, table-driven. Three tables decide, and a new shape is a new row, never a
// new regex: CLIENTS (which command takes a password on which flag), SECRET_NAME_SEGMENTS (which
// variable names hold one, read through the shared scrubber's own assignment pattern) and the two
// positional shapes (`user:password@host`, `user/password@db`).
//
// A command word counts only AT a command position: first word of a segment, after sudo/env/exec/
// nohup, after `--`, after `docker|kubectl exec <target>` or `docker run <image>`. A word inside a
// path argument (`cp -pr /var/lib/mysql /backup`) is no client.
//
// Honest limit: no rule set proves an arbitrary free-form command holds no secret. Not covered:
// a client missing from CLIENTS; a password read from a here-doc or a pipe; one built by shell
// expansion or `$(...)`; a secret in a URL query of a client's own flag; a literal under a name no
// table lists (`DB_SALT`); and a password in a free-text note.
import { ENV_SECRET_ASSIGNMENT_PATTERN } from '@forge/observability';

type Takes = 'glued' | 'next' | 'either' | 'user:pw' | 'user,pw' | 'user%pw';
interface ClientFlag {
  short?: string;
  long?: string;
  takes: Takes;
  /** the value must look like this to be a password (`pass:<x>` for openssl) */
  value?: RegExp;
}
interface Client {
  words: readonly string[];
  /** variable-name words that say the value is this client's arguments (`MYSQL_OPTS`) */
  names: readonly string[];
  /** a subcommand that must follow the word (`docker login`) */
  needs?: string;
  rule: string;
  flags: readonly ClientFlag[];
  /** a bare `user/password@db` argument (the Oracle clients) */
  positional?: boolean;
}

export const CLIENTS: readonly Client[] = [
  {
    words: [
      'mysql',
      'mysqldump',
      'mysqladmin',
      'mysqlshow',
      'mysqlimport',
      'mysqlcheck',
      'mysqlpump',
      'mariadb',
      'mariadb-dump',
      'mariadb-admin',
    ],
    names: ['mysql', 'mariadb'],
    rule: 'glued password flag',
    flags: [{ short: '-p', takes: 'glued' }],
  },
  {
    words: ['redis-cli'],
    names: ['redis'],
    rule: 'password flag of redis-cli',
    flags: [{ short: '-a', long: '--pass', takes: 'next' }],
  },
  {
    words: [
      'mongosh',
      'mongo',
      'mongodump',
      'mongorestore',
      'mongoexport',
      'mongoimport',
      'mongostat',
    ],
    names: ['mongo', 'mongosh'],
    rule: 'password flag of mongo',
    flags: [{ short: '-p', takes: 'either' }],
  },
  {
    words: ['docker', 'podman', 'nerdctl'],
    names: [],
    needs: 'login',
    rule: 'password flag of docker login',
    flags: [{ short: '-p', takes: 'either' }],
  },
  {
    words: ['sshpass'],
    names: ['sshpass'],
    rule: 'password flag of sshpass',
    flags: [{ short: '-p', takes: 'either' }],
  },
  {
    words: ['curl'],
    names: ['curl'],
    rule: 'user:password argument of curl',
    flags: [
      { short: '-u', long: '--user', takes: 'user:pw' },
      { long: '--proxy-user', short: '-U', takes: 'user:pw' },
    ],
  },
  {
    words: ['wget'],
    names: ['wget'],
    rule: 'password flag of wget',
    flags: [
      { long: '--http-password', takes: 'next' },
      { long: '--ftp-password', takes: 'next' },
      { long: '--proxy-password', takes: 'next' },
    ],
  },
  {
    words: ['lftp'],
    names: ['lftp'],
    rule: 'user,password argument of lftp',
    flags: [{ short: '-u', takes: 'user,pw' }],
  },
  {
    words: ['smbclient'],
    names: ['smbclient'],
    rule: 'user%password argument of smbclient',
    flags: [{ short: '-U', long: '--user', takes: 'user%pw' }],
  },
  {
    words: ['ldapsearch', 'ldapmodify', 'ldapadd', 'ldapdelete', 'ldapwhoami'],
    names: ['ldap'],
    rule: 'password flag of ldap client',
    flags: [{ short: '-w', long: '--password', takes: 'next' }],
  },
  {
    words: ['openssl'],
    names: ['openssl'],
    rule: 'password flag of openssl',
    flags: [
      { long: '-passin', takes: 'next', value: /^pass:(?!\$)\S/ },
      { long: '-passout', takes: 'next', value: /^pass:(?!\$)\S/ },
      { long: '-pass', takes: 'next', value: /^pass:(?!\$)\S/ },
    ],
  },
  {
    words: ['sqlplus', 'sqlcl', 'sql', 'rman', 'sqlldr', 'expdp', 'impdp'],
    names: ['sqlplus', 'oracle'],
    rule: 'user/password@db argument',
    flags: [],
    positional: true,
  },
  // psql, pg_dump, pg_restore, ssh, scp, tar, cp, mkdir take no password on a flag: `-p` is a port
  // or a mode there, and a password reaches them by PGPASSWORD (a name rule) or a prompt.
];

/** A name that holds a credential: its last word is in this set (the scrubber's list, plus PWD). */
const SECRET_NAME_SEGMENTS: ReadonlySet<string> = new Set([
  'PASSWORD',
  'PASSWD',
  'PASS',
  'PWD',
  'SECRET',
  'TOKEN',
  'PEPPER',
  'CREDENTIALS',
  'CREDENTIAL',
]);

const REFERENCE_VALUE = /^["']?\$/;

/** Whether `name` is a variable that holds a secret and is not the `*_FILE`/`*_PATH` form that holds where one is. */
export function isSecretName(name: string): boolean {
  if (/_(?:FILE|PATH)$/i.test(name)) return false;
  const upper = name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();
  const m = ENV_SECRET_ASSIGNMENT_PATTERN.exec(`${upper}=x`);
  // the name ENDS in the secret word (`DB_PASS`); `PASS_REF` names a reference and `PASSENGER` is another word
  const last = upper.split('_').pop() ?? '';
  return (m !== null || last === 'PWD') && SECRET_NAME_SEGMENTS.has(last);
}

/** A secret-named variable set to a literal (a `$REF` is a reference). */
export function isLiteralSecretAssignment(name: string, value: string): boolean {
  return isSecretName(name) && value.trim() !== '' && !REFERENCE_VALUE.test(value.trim());
}

const TOKEN_RE = /&&|\|\||[;&|\n]|(?:[^\s"';&|]+|"[^"]*"|'[^']*')+/g;
const OPERATOR_RE = /^(?:&&|\|\||[;&|\n])$/;

function unquote(t: string): string {
  return t.replace(/"([^"]*)"|'([^']*)'/g, (_m, a, b) => a ?? b ?? '');
}

/** The command segments of a line, each a list of words with quotes removed. */
function segmentsOf(line: string): { words: string[]; raw: string[] }[] {
  const out: { words: string[]; raw: string[] }[] = [];
  let cur = { words: [] as string[], raw: [] as string[] };
  for (const raw of line.match(TOKEN_RE) ?? []) {
    if (OPERATOR_RE.test(raw)) {
      if (cur.words.length) out.push(cur);
      cur = { words: [], raw: [] };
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

const base = (w: string) => w.slice(w.lastIndexOf('/') + 1);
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
function passwordIn(client: Client, args: readonly string[]): boolean {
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
      if (f.takes === 'user:pw' && !/^[^:]*:(?!["']?\$)\S+$/.test(value)) continue;
      if (f.takes === 'user,pw' && !/^[^,]+,(?!\$)\S+$/.test(value)) continue;
      if (f.takes === 'user%pw' && !/^[^%]+%(?!\$)\S+$/.test(value)) continue;
      return true;
    }
  }
  return false;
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
    for (const [k, inner] of Object.entries(value)) walk(inner, `${path}/${k}`, k, leaves, arrays);
}

/** The first credential a client table, a name rule or a positional shape finds in the order, judged over all its strings together. */
export function credentialIn(value: unknown, path = ''): CredentialHit | null {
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
    for (const seg of segmentsOf(text)) {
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
          if (passwordIn(client, args)) return { where, rule: client.rule };
        }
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
  for (const l of leaves) {
    if (BARE_URL_PASSWORD.test(l.text)) return { where: l.where, rule: 'user:password@host' };
  }
  // arguments given apart from their command: a flag-leading value beside a client's command word,
  // or under a name that says which client it is for (`MYSQL_OPTS`)
  for (const l of leaves) {
    const words = segmentsOf(l.text).flatMap((s) => s.words);
    const flagLeading = /^\s*-/.test(l.text);
    const hinted = l.key ? hintedClient(l.key) : null;
    if (hinted && passwordIn(hinted, words)) return { where: l.where, rule: hinted.rule };
    if (!flagLeading) continue;
    for (const c of present.keys())
      if (passwordIn(c, words)) return { where: l.where, rule: c.rule };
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

function namedLiteralIn(value: unknown, path: string): CredentialHit | null {
  if (Array.isArray(value)) {
    for (const [i, item] of value.entries()) {
      const hit = namedLiteralIn(item, `${path}/${i}`);
      if (hit) return hit;
    }
    return null;
  }
  if (value === null || typeof value !== 'object') return null;
  for (const [k, inner] of Object.entries(value)) {
    if (typeof inner === 'string' && isLiteralSecretAssignment(k, inner))
      return { where: `${path}/${k}`, rule: 'secret-named variable set to a literal' };
    const hit = namedLiteralIn(inner, `${path}/${k}`);
    if (hit) return hit;
  }
  return null;
}
