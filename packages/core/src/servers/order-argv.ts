// The argv a set_command order or a session line may carry: a listed client, its listed flags, typed
// values (ISS-1889); a new legitimate command is one row of CLIENT_ROWS. An exec order is admitted by
// no list: `exec-argv.ts` classifies it (ISS-2338). The denylist is refused by name on every route.

import type { Refusal } from '../lib/refusal.js';
import { deniedOperation, deniedRefusal } from './exec-denylist.js';
import { isPath, refuse } from './order-values.js';

const ARGV_LEGAL = 'a list of up to 40 words: a listed client, its listed flags and typed values';

// ---- argv: a client, its flags -----------------------------------------------------------------

type ArgType =
  | 'int'
  | 'csv'
  | 'name'
  | 'host'
  | 'path'
  | 'script'
  | 'k8sres'
  | 'selector'
  | 'since'
  | 'token'
  | 'slug'
  | 'hex'
  | 'counts'
  | 'feedgroup'
  | 'uuid'
  | 'text'
  | `enum:${string}`;
type FlagSpec = 'switch' | ArgType;

type ClientRow = {
  /** the words that open the argv: client, then any fixed subcommand */
  words: readonly string[];
  /** flag -> 'switch' or the type of its value (`--f=v`, `--f v`, and `-fV` for a short flag of an int) */
  flags: Record<string, FlagSpec>;
  /** typed positionals, in order, then `rest` for any number more */
  args?: readonly ArgType[];
  rest?: ArgType;
};

const ARG_TEST = (type: ArgType, v: string): boolean => {
  if (type.startsWith('enum:')) return type.slice(5).split('|').includes(v);
  switch (type) {
    case 'int':
      return /^[0-9]{1,7}$/.test(v);
    case 'csv':
      return v.length <= 1200 && /^[A-Za-z0-9_.:-]{1,80}(?:,[A-Za-z0-9_.:-]{1,80}){0,40}$/.test(v);
    case 'name':
      return /^[A-Za-z][A-Za-z0-9_.-]{0,62}$/.test(v);
    case 'host':
      return /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/.test(v);
    case 'path':
      return isPath(v);
    case 'script':
      return (
        /^[A-Za-z0-9_./-]{1,150}\.(?:js|mjs|cjs|py|php)$/.test(v) &&
        !v.startsWith('-') &&
        !v.split('/').includes('..')
      );
    case 'k8sres':
      return /^[a-z][a-z0-9.-]{0,62}(?:\/[a-z0-9][a-z0-9.-]{0,127})?$/.test(v);
    case 'selector':
      return /^[A-Za-z0-9_./-]{1,63}=[A-Za-z0-9_.-]{1,63}(?:,[A-Za-z0-9_./-]{1,63}=[A-Za-z0-9_.-]{1,63}){0,9}$/.test(
        v,
      );
    case 'since':
      return /^[1-9][0-9]{0,3}[smhd]$/.test(v);
    case 'slug':
      return /^[a-z0-9-]{1,64}$/.test(v);
    case 'token':
      return /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/.test(v);
    case 'hex':
      return /^(?:sha256:)?[a-f0-9]{8,128}$/.test(v);
    case 'counts':
      return /^(?:[A-Za-z][A-Za-z0-9_.-]{0,40}[=:])?[0-9]{1,9}(?:,(?:[A-Za-z][A-Za-z0-9_.-]{0,40}[=:])?[0-9]{1,9}){0,19}$/.test(
        v,
      );
    case 'feedgroup':
      return /^feed:[A-Za-z0-9_.-]{1,100}$/.test(v);
    case 'uuid':
      return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
    case 'text':
      return /^[\p{L}\p{N}][\p{L}\p{N} _.,@()'-]{0,119}$/u.test(v);
    default:
      return false;
  }
};

const ARG_LEGAL: Record<string, string> = {
  int: 'a whole number',
  csv: 'comma-joined names',
  name: 'a name',
  host: 'a hostname',
  path: 'an absolute or ./ path',
  script: 'a script path ending .js, .mjs, .cjs, .py or .php',
  k8sres: 'a resource kind or kind/name',
  selector: 'key=value labels joined by commas',
  since: 'a number and one of s, m, h, d',
  token: 'a plain token of letters, digits, . _ -',
  slug: 'a slug of lowercase letters, digits and -, at most 64',
  hex: 'a hex digest, optionally sha256:-prefixed',
  counts: 'whole numbers or name=number pairs joined by commas',
  feedgroup: 'a feed: group id',
  uuid: 'a uuid',
  text: 'short plain text without shell characters',
};
const argLegal = (t: ArgType) =>
  t.startsWith('enum:') ? `one of ${t.slice(5).split('|').join(', ')}` : ARG_LEGAL[t];

const QUEUE_WORK_FLAGS: Record<string, FlagSpec> = {
  '--queue': 'csv',
  '--tries': 'int',
  '--timeout': 'int',
  '--memory': 'int',
  '--sleep': 'int',
  '--max-jobs': 'int',
  '--max-time': 'int',
  '--backoff': 'int',
  '--rest': 'int',
  '--delay': 'int',
  '--name': 'name',
  '--once': 'switch',
  '--stop-when-empty': 'switch',
  '--force': 'switch',
};

const GWORK_BOT = '/usr/local/bin/gwork-inventory-bot';

/**
 * The clients an argv may name, with the flags each may carry. SEEDED from the orders approved in
 * the field (php artisan queue:work: catalog-api c12 set_command 2521895f) and from the must-pass
 * cases of the replay fixture; a new legitimate shape is one row, reviewed as one. A client that
 * takes a password on a flag (mysql, redis-cli -a, curl -u, ...) is simply not listed.
 */
export const CLIENT_ROWS: readonly ClientRow[] = [
  { words: ['php', 'artisan', 'queue:work'], flags: QUEUE_WORK_FLAGS },
  { words: ['php', 'artisan', 'queue:restart'], flags: {} },
  { words: ['php', 'artisan', 'schedule:run'], flags: {} },
  { words: ['php', 'artisan', 'cache:clear'], flags: {} },
  { words: ['php', 'artisan', 'config:clear'], flags: {} },
  { words: ['php', 'artisan', 'migrate:status'], flags: {} },
  { words: ['php', 'artisan', 'migrate'], flags: { '--force': 'switch' } },
  {
    words: ['node'],
    flags: {
      '--port': 'int',
      '--concurrency': 'int',
      '--queue': 'name',
      '--max-old-space-size': 'int',
    },
    args: ['script'],
  },
  {
    words: ['redis-cli'],
    flags: { '-h': 'host', '-p': 'int', '-n': 'int' },
    args: ['enum:ping|info|dbsize'],
  },
  {
    words: ['psql'],
    flags: {
      '-h': 'host',
      '-p': 'int',
      '-U': 'name',
      '-d': 'name',
      '-w': 'switch',
      '-l': 'switch',
      '--version': 'switch',
    },
  },
  {
    words: ['node', 'dist/scripts/phone-canonical-dry-run.js'],
    flags: { '--recount': 'switch', '--out': 'path', '--tenant': 'token', '--country': 'token' },
  },
  {
    words: ['node', 'dist/scripts/phone-canonical-apply.js'],
    flags: {
      '--confirm': 'switch',
      '--digest': 'hex',
      '--undo-file': 'path',
      '--undo': 'switch',
      '--approved-counts': 'counts',
      '--tenant': 'token',
      '--country': 'token',
    },
  },
  {
    words: ['node', 'dist/scripts/phone-joined-count.js'],
    flags: { '--tenant': 'slug', '-h': 'switch' },
  },
  { words: [GWORK_BOT, 'version'], flags: {} },
  {
    words: [GWORK_BOT, 'allowlist-add'],
    flags: { '--group': 'feedgroup', '--name': 'text', '--by': 'text' },
  },
  {
    words: [GWORK_BOT, 'group-link'],
    flags: { '--group': 'feedgroup', '--building': 'uuid', '--by': 'text' },
  },
  { words: [GWORK_BOT, 'reprocess-no-name'], flags: { '--dry-run': 'switch' } },
  { words: ['tail'], flags: { '-n': 'int' }, args: ['path'] },
  {
    words: ['ls'],
    flags: { '-l': 'switch', '-a': 'switch', '-h': 'switch', '-1': 'switch' },
    rest: 'path',
  },
  { words: ['mkdir'], flags: { '-p': 'switch', '-v': 'switch' }, rest: 'path' },
  // the kubectl a scoped session line may type (kubectl.mjs holds the verb guards again on the agent)
  {
    words: ['kubectl', 'get'],
    flags: {
      '-n': 'name',
      '--namespace': 'name',
      '-o': 'enum:json|yaml|wide|name',
      '-l': 'selector',
      '--selector': 'selector',
      '--show-labels': 'switch',
    },
    rest: 'k8sres',
  },
  {
    words: ['kubectl', 'describe'],
    flags: { '-n': 'name', '--namespace': 'name' },
    rest: 'k8sres',
  },
  {
    words: ['kubectl', 'logs'],
    flags: {
      '-n': 'name',
      '--namespace': 'name',
      '-c': 'name',
      '--tail': 'int',
      '--since': 'since',
      '--previous': 'switch',
      '--all-containers': 'switch',
    },
    rest: 'k8sres',
  },
  { words: ['kubectl', 'top'], flags: { '-n': 'name', '--namespace': 'name' }, rest: 'k8sres' },
  {
    words: ['kubectl', 'rollout', 'status'],
    flags: { '-n': 'name', '--namespace': 'name' },
    rest: 'k8sres',
  },
];

const HUMAN_ROUTE =
  'to run a command that is not listed, order it as an exec, which a person reads and approves when it can write, or ask for the client or flag to be added as one row of the allowlist';

function clientsListed(): string {
  return [...new Set(CLIENT_ROWS.map((r) => r.words.join(' ')))].join(', ');
}

/** The problem with an argv, as a phrase that names the field and what is legal and never the value; null when it is clean. */
function argvProblem(argv: readonly string[]): string | null {
  const head = argv[0] as string;
  const rows = CLIENT_ROWS.filter((r) => r.words[0] === head);
  if (rows.length === 0 && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/.test(head)) {
    return 'its first word is not a bare client name (a path, a shell word or an assignment is no client)';
  }
  if (rows.length === 0) return `its client is not listed (listed: ${clientsListed()})`;
  const row = rows
    .filter((r) => r.words.every((w, i) => argv[i] === w))
    .sort((a, b) => b.words.length - a.words.length)[0];
  if (!row)
    return `that client's subcommand is not listed (listed: ${rows.map((r) => r.words.join(' ')).join(', ')})`;
  const rest = argv.slice(row.words.length);
  let positional = 0;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i] as string;
    if (a.startsWith('-') && a.length > 1) {
      const [flag, glued] = a.startsWith('--')
        ? (a.split(/=(.*)/s, 2) as [string, string?])
        : [a, undefined];
      const spec = row.flags[flag];
      if (spec !== undefined) {
        if (spec === 'switch') {
          if (glued !== undefined) return `flag ${flag} takes no value`;
          continue;
        }
        const value = glued ?? rest[++i];
        if (value === undefined || !ARG_TEST(spec, value))
          return `the value of flag ${flag} is not ${argLegal(spec)}`;
        continue;
      }
      // a short flag glued to an int value (`-p5432`), or several short switches (`-la`)
      if (!a.startsWith('--')) {
        const short = `-${a[1]}`;
        const sp = row.flags[short];
        if (sp !== undefined && sp !== 'switch' && ARG_TEST(sp, a.slice(2))) continue;
        if (
          /^-[A-Za-z0-9]{2,}$/.test(a) &&
          [...a.slice(1)].every((c) => row.flags[`-${c}`] === 'switch')
        )
          continue;
      }
      return `flag ${flag.length > 24 ? '<flag>' : flag} is not listed for ${row.words.join(' ')} (listed: ${Object.keys(row.flags).join(', ') || 'none'})`;
    }
    const type = row.args?.[positional] ?? row.rest;
    if (!type) return `${row.words.join(' ')} takes no argument here`;
    if (!ARG_TEST(type, a)) return `argument ${positional + 1} is not ${argLegal(type)}`;
    positional++;
  }
  return null;
}

/** The refusal for a `set_command` / session-line argv that is denylisted, or not a listed client with its listed flags and typed values. */
export function argvFault(
  at: string,
  where: string,
  value: unknown,
  route: 'set_command' | 'line',
): Refusal | null {
  const ok =
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= 40 &&
    value.every((w) => typeof w === 'string' && w.length > 0 && w.length <= 500);
  if (!ok) return refuse(where, `${at}: ${where.split('/').pop()} is ${ARGV_LEGAL}`);
  const denied = deniedOperation(value as string[]);
  if (denied) return deniedRefusal(at, where, denied);
  const problem = argvProblem(value as string[]);
  if (!problem) return null;
  const offer =
    route === 'set_command'
      ? `Not passed through: ${HUMAN_ROUTE}`
      : `Not passed through: order it as an exec command instead (a read-only one runs at once, one that can write waits for a person who sees it), or a person runs it under a root_session access grant`;
  return refuse(
    where,
    `${at}: ${where.split('/').pop()} refused, ${problem}. ${offer}. Nothing of the submitted words is repeated here`,
  );
}

/**
 * A typed line of a scoped session: a kubectl line (its words, with or without the leading
 * `kubectl`) or an exec line (its command). Held to the same client rows as an order.
 */
export function lineShapeFault(line: {
  kind: string;
  argv?: unknown;
  command?: unknown;
}): Refusal | null {
  if (line.kind === 'kubectl') {
    const words = Array.isArray(line.argv) ? (line.argv as unknown[]) : null;
    const full = words && words[0] !== 'kubectl' ? ['kubectl', ...words] : words;
    return argvFault('session kubectl line', '/line/argv', full, 'line');
  }
  return argvFault('session exec line', '/line/command', line.command, 'line');
}
