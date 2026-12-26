// ISS-2303: a child runs in a process group of its own, killed and waited on whole, so nothing it started
// outlives the call as a zombie reparented to core's PID 1.
import { spawn } from 'node:child_process';
import { logger } from './logger.js';

export interface GroupRunOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  maxBuffer: number;
  settleMs?: number;
}

export interface GroupRun {
  stdout: string;
  stderr: string;
  code: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  overflowed: boolean;
  error: string | null;
}

function groupStands(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function killGroup(pgid: number): void {
  try {
    process.kill(-pgid, 'SIGKILL');
  } catch {}
}

export function runInOwnGroup(
  bin: string,
  argv: readonly string[],
  opts: GroupRunOptions,
): Promise<GroupRun> {
  const settleMs = opts.settleMs ?? 2_000;
  return new Promise((settle) => {
    let settled = false;
    const resolve = (run: GroupRun) => {
      if (settled) return;
      settled = true;
      settle(run);
    };
    const child = spawn(bin, [...argv], {
      cwd: opts.cwd,
      env: opts.env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const pgid = child.pid;
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let overflowed = false;
    let error: string | null = null;
    const take = (which: 'out' | 'err') => (chunk: Buffer) => {
      const text = chunk.toString();
      if (which === 'out') stdout += text;
      else stderr += text;
      if (Buffer.byteLength(which === 'out' ? stdout : stderr) > opts.maxBuffer && pgid) {
        overflowed = true;
        killGroup(pgid);
      }
    };
    child.stdout?.on('data', take('out'));
    child.stderr?.on('data', take('err'));
    const timer = setTimeout(() => {
      timedOut = true;
      if (pgid) killGroup(pgid);
    }, opts.timeoutMs);
    child.on('exit', () => {
      if (pgid) killGroup(pgid);
    });
    child.on('error', (err) => {
      error = err.message;
      if (!pgid) {
        clearTimeout(timer);
        resolve({ stdout, stderr, code: null, signal: null, timedOut, overflowed, error });
      }
    });
    child.on('close', async (code, signal) => {
      clearTimeout(timer);
      if (pgid) {
        const until = Date.now() + settleMs;
        while (groupStands(pgid) && Date.now() < until) {
          await new Promise((r) => setTimeout(r, 10));
        }
        if (groupStands(pgid)) {
          logger.warn(
            { pgid, bin, settleMs },
            'process-group: a group was killed and a process of it still stands: with no init to reap it, it stays a zombie',
          );
        }
      }
      resolve({ stdout, stderr, code, signal, timedOut, overflowed, error });
    });
  });
}
