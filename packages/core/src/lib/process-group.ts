// A child core runs is started in a process group of its own and the whole group is reaped before
// the call returns (ISS-2303). A child that dies or is killed leaves whatever it started itself, a
// `git` and its transport under the `forge` CLI the assistant runs, to be reparented to core's PID 1:
// node never waits on a process it did not start, so each became a zombie, 2,112 of them on beta's
// core. Killing the group takes them with the child, and an init (compose `init: true`) reaps them.

import { spawn } from 'node:child_process';
import { logger } from './logger.js';

export interface GroupRunOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  /** Past this the whole group is killed and the run reads `timedOut`. */
  timeoutMs: number;
  /** Past this many bytes on stdout or stderr the whole group is killed and the run reads `overflowed`. */
  maxBuffer: number;
  /** How long a group left behind is waited on once killed; zero waits not at all. */
  settleMs?: number;
}

export interface GroupRun {
  stdout: string;
  stderr: string;
  /** The child's exit code; null where a signal ended it or it could not start. */
  code: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  overflowed: boolean;
  /** Why the child could not be started, where it could not. */
  error: string | null;
}

/** Whether any process is still in group `pgid`, a zombie no one has waited on included. */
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

/**
 * `bin argv` in a process group of its own. Once the child exits, or past `timeoutMs`, every process
 * left in its group is killed and waited on until none stands, so nothing it started outlives the
 * call; one still standing after `settleMs` is logged with its group, never silently left.
 */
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
    // the child is done: what it left in its group goes with it, and its pipes close
    child.on('exit', () => {
      if (pgid) killGroup(pgid);
    });
    child.on('error', (err) => {
      error = err.message;
      // a child that never started has no group and no close to wait for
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
