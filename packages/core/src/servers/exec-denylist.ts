// The hard denylist (ISS-2338) in every form reaching it, Symfony's unambiguous abbreviations included.

import type { Refusal } from '../lib/refusal.js';
import { screenText } from './screen-text.js';

export const base = (word: string) => word.slice(word.lastIndexOf('/') + 1).toLowerCase();

const DENIED_ARTISAN = ['migrate:fresh', 'migrate:reset', 'migrate:refresh', 'db:wipe'] as const;
export const DENIED_OPERATIONS = [...DENIED_ARTISAN, 'rm -r on /'] as const;

function deniedArtisan(word: string): string | undefined {
  const [ns, name, ...more] = word.toLowerCase().split(':');
  if (!ns || !name || more.length > 0) return undefined;
  return DENIED_ARTISAN.find((op) => {
    const [opNs, opName] = op.split(':') as [string, string];
    return opNs.startsWith(ns) && opName.startsWith(name);
  });
}

const SHELLS = new Set(['sh', 'bash', 'dash', 'zsh', 'ash', 'ksh']);
const WRAPPERS = new Set(['sudo', 'env', 'nice', 'nohup', 'timeout', 'time', 'exec', 'command']);

function shellCommands(script: string): string[][] {
  return script
    .split(/;|&&|\|\||\||&|\n|\$\(|`|\)/)
    .map((part) =>
      part
        .trim()
        .split(/\s+/)
        .map((w) => w.replace(/^['"]+|['"]+$/g, ''))
        .filter(Boolean),
    )
    .filter((words) => words.length > 0);
}

function unwrapped(argv: string[]): string[] {
  let i = 1;
  const head = base(argv[0] ?? '');
  while (i < argv.length) {
    const w = argv[i] as string;
    if (w === '--') return argv.slice(i + 1);
    if (head === 'sudo' && /^-[ugCDhpRrTt]$/.test(w)) i += 2;
    else if (head === 'env' && w === '-u') i += 2;
    else if (head === 'nice' && w === '-n') i += 2;
    else if (w.startsWith('-') || (head === 'env' && w.includes('='))) i += 1;
    else if (head === 'timeout' && /^[0-9.]+[smhd]?$/.test(w)) i += 1;
    else break;
  }
  return argv.slice(i);
}

function deniedRmRoot(argv: string[]): boolean {
  const rest = argv.slice(1);
  const recursive = rest.some((w) => w === '--recursive' || /^-[A-Za-z]*[rR][A-Za-z]*$/.test(w));
  const isRoot = (w: string) => {
    if (!w.startsWith('/')) return false;
    const parts: string[] = [];
    for (const seg of w.split('/')) {
      if (seg === '' || seg === '.') continue;
      if (seg === '..') parts.pop();
      else parts.push(seg);
    }
    return parts.length === 0 || (parts.length === 1 && parts[0] === '*');
  };
  return recursive && rest.some(isRoot);
}

export function deniedOperation(raw: readonly string[], depth = 0): string | undefined {
  const argv = raw.map(screenText);
  const head = base(argv[0] ?? '');
  if (depth > 4 || argv.length === 0) return undefined;
  if (WRAPPERS.has(head)) return deniedOperation(unwrapped(argv), depth + 1);
  if (SHELLS.has(head)) {
    const at = argv.findIndex((w, i) => i > 0 && /^-[a-z]*c[a-z]*$/.test(w));
    const script = at > 0 ? argv[at + 1] : undefined;
    if (script === undefined) return undefined;
    for (const words of shellCommands(script)) {
      const found = deniedOperation(words, depth + 1);
      if (found) return found;
    }
    return undefined;
  }
  if (head === 'rm') return deniedRmRoot(argv) ? 'rm -r on /' : undefined;
  const artisanAt = argv.findIndex((w) => base(w) === 'artisan');
  if (artisanAt < 0) return undefined;
  const words = argv.slice(artisanAt + 1).filter((w) => !w.startsWith('-'));
  return words.slice(0, 2).map(deniedArtisan).find(Boolean);
}

export function deniedRefusal(at: string, where: string, operation: string): Refusal {
  return {
    code: 'SERVER_COMMAND_ARGV_DENYLISTED',
    path: where,
    detail: `${at}: this argv is ${operation}, one of the operations that never run through this door, whoever approves (${DENIED_OPERATIONS.join(', ')}, in any form that reaches them). A person runs it on the machine by hand if it is truly meant`,
  };
}

export function storedArgvDenial(action: string, params: unknown): Refusal | null {
  if (action !== 'exec' && action !== 'set_command') return null;
  const command = (params as { command?: unknown } | null)?.command;
  if (!Array.isArray(command) || !command.every((w) => typeof w === 'string')) return null;
  const denied = deniedOperation(command);
  return denied ? deniedRefusal(`${action} order`, '/params/command', denied) : null;
}
