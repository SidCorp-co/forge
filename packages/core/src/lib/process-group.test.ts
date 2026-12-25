/**
 * ISS-2303: a child core runs leaves nothing it started behind it. The planted child starts a
 * grandchild of its own and exits (or hangs past the time budget); once the call returns, the
 * grandchild stands nowhere, alive or as a zombie, and no child of this process is left unwaited.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { runInOwnGroup } from './process-group.js';

const linux = process.platform === 'linux';

/** The state letter of `pid` (`R`, `S`, `Z`, …), or null where no such process stands. */
function stateOf(pid: number): string | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[0] ?? null;
  } catch {
    return null;
  }
}

/** Every process whose parent is this one and that has exited unwaited. */
function zombieChildren(): number[] {
  return readdirSync('/proc')
    .filter((d) => /^\d+$/.test(d))
    .flatMap((d) => {
      try {
        const stat = readFileSync(`/proc/${d}/stat`, 'utf8');
        const [state, ppid] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
        return state === 'Z' && Number(ppid) === process.pid ? [Number(d)] : [];
      } catch {
        return [];
      }
    });
}

/** Whether `pid` still stands a moment after the call, given its reaper a moment to reap it. */
async function stands(pid: number): Promise<boolean> {
  for (let i = 0; i < 50; i++) {
    if (stateOf(pid) === null) return false;
    await new Promise((r) => setTimeout(r, 10));
  }
  return true;
}

// in a directory of no repository: what the children run reads nothing of the tree
const opts = { cwd: tmpdir(), env: process.env, maxBuffer: 1 << 20 };

/** A node child that starts a sleeping node of its own, says its pid, then exits or (`hang`) waits. */
const leaving = (hang: boolean): string[] => [
  '-e',
  `const s = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30000)'], { stdio: 'ignore' });
   process.stdout.write(String(s.pid));
   ${hang ? 'setInterval(() => {}, 1000);' : 's.unref(); process.exit(0);'}`,
];

describe.runIf(linux)('runInOwnGroup', () => {
  it('reaps what a child left behind when it exits, and leaves no zombie of its own', async () => {
    const run = await runInOwnGroup(process.execPath, leaving(false), {
      ...opts,
      timeoutMs: 10_000,
    });
    const grandchild = Number(run.stdout.trim());
    expect(run).toMatchObject({ code: 0, timedOut: false, overflowed: false, error: null });
    expect(grandchild).toBeGreaterThan(0);
    expect(await stands(grandchild), `the sleep the child started (${grandchild})`).toBe(false);
    expect(zombieChildren()).toEqual([]);
  });

  it('kills the whole group past its time budget and returns once none of it stands', async () => {
    const started = Date.now();
    const run = await runInOwnGroup(process.execPath, leaving(true), {
      ...opts,
      timeoutMs: 300,
    });
    const grandchild = Number(run.stdout.trim());
    expect(run.timedOut).toBe(true);
    expect(run.code).toBeNull();
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(await stands(grandchild), `the sleep the child started (${grandchild})`).toBe(false);
    expect(zombieChildren()).toEqual([]);
  });

  it('kills the group once its output passes the cap', async () => {
    const run = await runInOwnGroup(
      process.execPath,
      ['-e', "setInterval(() => process.stdout.write('x'.repeat(8192)), 1)"],
      {
        ...opts,
        maxBuffer: 64 * 1024,
        timeoutMs: 10_000,
      },
    );
    expect(run.overflowed).toBe(true);
    expect(run.code).toBeNull();
    expect(zombieChildren()).toEqual([]);
  });

  it('says why a child could not start, and resolves', async () => {
    const run = await runInOwnGroup(process.execPath, ['-e', '0'], {
      ...opts,
      cwd: '/nonexistent/forge-chat',
      timeoutMs: 1_000,
    });
    expect(run.error).toMatch(/ENOENT/);
    expect(run.code).toBeNull();
  });
});
