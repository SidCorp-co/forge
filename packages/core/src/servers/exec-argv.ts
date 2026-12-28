// No client list admits an exec argv (ISS-2338): read-only runs at once, else a person approves; the
// read-only table only routes, so a gap in it costs an approval, never a leak.

import { isServerSecretReference } from '@forge/contracts/servers';
import type { Refusal } from '../lib/refusal.js';
import { base, deniedOperation, deniedRefusal } from './exec-denylist.js';
import { logValueHoldsSecret } from './report-shapes.js';
import { screenText } from './screen-text.js';

export type ExecPath = 'read' | 'write';

const ARGV_LEGAL = 'a list of 1 to 40 words, each 1 to 500 characters';
const isArgv = (v: unknown): v is string[] =>
  Array.isArray(v) &&
  v.length > 0 &&
  v.length <= 40 &&
  v.every((w) => typeof w === 'string' && w.length > 0 && w.length <= 500);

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

const READ_ANY_ARGS = new Set([
  'ls',
  'cat',
  'head',
  'tail',
  'wc',
  'grep',
  'stat',
  'df',
  'du',
  'free',
  'uptime',
  'whoami',
  'id',
  'pwd',
  'ps',
  'uname',
  'which',
  'md5sum',
  'sha256sum',
]);
const READ_ARTISAN = new Set([
  'migrate:status',
  'route:list',
  'schedule:list',
  'event:list',
  'queue:failed',
  'queue:monitor',
  'db:show',
  'db:table',
  'model:show',
  'about',
  'list',
  '--version',
]);
const VERSION_FLAGS = new Set(['-v', '-V', '--version']);
const FIND_WRITES = /^-(?:delete|exec|execdir|ok|okdir|fprint0?|fprintf|fls)$/;

function readOnly(argv: string[]): boolean {
  const [first = '', ...rest] = argv;
  const head = first.includes('/') ? '' : first;
  if (rest.some((w) => /^--output(?:=|$)/.test(w))) return false;
  if (READ_ANY_ARGS.has(head)) return true;
  if (head === 'find') return !rest.some((w) => FIND_WRITES.test(w));
  if (head === 'date') return !rest.some((w) => w === '-s' || w.startsWith('--set'));
  if (head === 'hostname') return rest.length === 0;
  if (head === 'php' && rest[0] === 'artisan')
    return rest.length === 2 && READ_ARTISAN.has(rest[1] as string);
  if (['php', 'node', 'psql', 'python3', 'composer'].includes(head))
    return rest.length === 1 && VERSION_FLAGS.has(rest[0] as string);
  if (head === 'git') return ['status', 'log', 'show', 'diff', 'rev-parse'].includes(rest[0] ?? '');
  if (head === 'redis-cli') {
    const words = rest.filter((w, i) => !/^-[hpn]$/.test(w) && !/^-[hpn]$/.test(rest[i - 1] ?? ''));
    return words.length === 1 && ['ping', 'info', 'dbsize'].includes(words[0] as string);
  }
  return false;
}

export function execPathOf(raw: readonly string[]): ExecPath {
  const argv = [...raw];
  if (argv.some((w) => screenText(w) !== w)) return 'write';
  return readOnly(argv) ? 'read' : 'write';
}

const SECRET_WAY =
  'A credential is never typed in an argv: keep it on the machine as secret://<name> (a set_env value) and let the command read it from its environment';

export function execArgvFault(at: string, where: string, value: unknown): Refusal | null {
  if (!isArgv(value)) {
    return {
      code: 'SERVER_COMMAND_PARAM_SHAPE',
      path: where,
      detail: `${at}: command is ${ARGV_LEGAL}`,
    };
  }
  const leak = argvCredential(value);
  if (leak) {
    return {
      code: 'SERVER_COMMAND_PARAM_SECRET',
      path: `${where}/${leak.index}`,
      detail: `${at}: argument ${leak.index} holds a credential (${leak.rule}), so the order is refused before it is saved. ${SECRET_WAY}. Nothing of the submitted words is repeated here`,
    };
  }
  const denied = deniedOperation(value);
  return denied ? deniedRefusal(at, where, denied) : null;
}
