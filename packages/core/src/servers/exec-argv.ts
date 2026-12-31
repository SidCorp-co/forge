// No client list admits an argv (ISS-2338): read-only runs at once, else a person approves; the
// read-only table only routes, so a gap in it costs an approval, never a leak.

import type { ServerActionEntry, ServerCommandRequest } from '@forge/contracts/servers';
import type { TierReach } from '@forge/contracts/tiers';
import type { Refusal } from '../lib/refusal.js';
import { deniedOperation, deniedRefusal } from './exec-denylist.js';
import { argvCredential } from './report-shapes.js';
import { screenText } from './screen-text.js';

export type ExecPath = 'read' | 'write';

const ARGV_LEGAL = 'a list of 1 to 40 words, each 1 to 500 characters';
const isArgv = (v: unknown): v is string[] =>
  Array.isArray(v) &&
  v.length > 0 &&
  v.length <= 40 &&
  v.every((w) => typeof w === 'string' && w.length > 0 && w.length <= 500);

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
const KUBECTL_READS = new Set([
  'get',
  'describe',
  'logs',
  'top',
  'version',
  'explain',
  'api-resources',
  'rollout status',
  'rollout history',
  'auth can-i',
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
  if (head === 'kubectl')
    return KUBECTL_READS.has(rest.slice(0, 2).join(' ')) || KUBECTL_READS.has(rest[0] ?? '');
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
      detail: `${at}: ${where.split('/').pop()} is ${ARGV_LEGAL}`,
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

export const ARGV_ACTIONS: readonly string[] = ['exec', 'set_command'];

export function argvReads(request: ServerCommandRequest): boolean {
  const command = request.params?.command;
  return (
    Array.isArray(command) &&
    command.every((w) => typeof w === 'string') &&
    execPathOf(command as string[]) === 'read'
  );
}

export function argvRouted(
  entry: ServerActionEntry | undefined,
  request: ServerCommandRequest,
  read: TierReach,
): ServerActionEntry | undefined {
  if (!entry || !ARGV_ACTIONS.includes(entry.action)) return entry;
  const reads = argvReads(request);
  if (entry.action === 'set_command') return reads ? entry : { ...entry, needsApproval: true };
  return reads ? { ...entry, writes: false, needsApproval: read === 'approval' } : entry;
}
