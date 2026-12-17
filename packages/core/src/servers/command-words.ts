// The words of a command line: its segments and where a command begins in each (BC-8).

import { base } from './credential-clients.js';

const TOKEN_RE = /&&|\|\||[;&|\n]|(?:[^\s"';&|]+|"[^"]*"|'[^']*')+/g;
const OPERATOR_RE = /^(?:&&|\|\||[;&|\n])$/;

function unquote(t: string): string {
  return t.replace(/"([^"]*)"|'([^']*)'/g, (_m, a, b) => a ?? b ?? '');
}

/** The command segments of a line, each a list of words with quotes removed. */
export interface Segment {
  words: string[];
  raw: string[];
  /** the operator that ended the segment before this one (`|`, `&&`, `;`) */
  after: string | null;
}
export function segmentsOf(line: string): Segment[] {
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

export const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** Indexes of `words` where a command begins. */
export function commandStarts(words: readonly string[]): number[] {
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
