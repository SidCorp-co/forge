// A database backup that proves itself (ISS-1847, REQ-126 BC-9): the dump is streamed to a file on
// the ops machine while its size and sha256 are counted, then read back from disk and its table of
// contents listed. The answer is the size, the sha256 and the entry count; the dump itself never
// leaves the machine and no password is used: the dump runs as a database user inside the workload.

import { mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { digestOfFile } from './exec.mjs';
import { AgentRefusal, paramsOf, targetAllowed } from './params.mjs';

export const BACKUP_PARAMS = {
  target: ['name', true],
  db: ['name', true],
  user: ['name', false],
};

const K8S_BACKUP_PARAMS = { ...BACKUP_PARAMS, target: ['workload', true] };
export const backupParamsOf = (kind, params) =>
  paramsOf('backup_db', params, kind === 'k8s' ? K8S_BACKUP_PARAMS : BACKUP_PARAMS);

/**
 * `exec` is the argv prefix that runs a command inside the target, `execStdin` the same with stdin
 * open; both come from the kind's executor.
 */
export async function backupDb(ctx, { exec, execStdin }) {
  const p = backupParamsOf(ctx.server.kind, ctx.params);
  targetAllowed(ctx.server, p.target);
  if (!ctx.server.backupDir) {
    throw new AgentRefusal(
      'AGENT_BACKUP_DIR_UNSET',
      `${ctx.server.name} has no backupDir in this agent's config, so there is nowhere to keep a dump`,
    );
  }
  mkdirSync(ctx.server.backupDir, { recursive: true, mode: 0o700 });
  const stamp = ctx.now().toISOString().replace(/[:.]/g, '-');
  const path = join(ctx.server.backupDir, `${ctx.server.name}-${p.db}-${stamp}.dump`);
  const dump = await ctx.toFile(exec.file, [...exec.args, 'pg_dump', '-U', p.user ?? 'postgres', '-Fc', p.db], path, {
    env: exec.env,
  });
  if (dump.code !== 0 || dump.bytes === 0) {
    return {
      ok: false,
      result: `pg_dump of ${p.db} failed (exit ${dump.code}, ${dump.bytes} bytes): ${dump.stderr.trim() || 'no message'}`,
    };
  }
  const back = await ctx.digest(path);
  if (back.sha256 !== dump.sha256 || back.bytes !== dump.bytes) {
    return {
      ok: false,
      result: `the dump read back from disk differs from what was written (${back.bytes} bytes, sha256 ${back.sha256})`,
    };
  }
  const toc = await ctx.run(execStdin.file, [...execStdin.args, 'pg_restore', '-l'], {
    stdinPath: path,
    env: execStdin.env,
  });
  const entries = toc.stdout.split('\n').filter((l) => l.trim() && !l.startsWith(';')).length;
  if (toc.code !== 0 || entries === 0) {
    return {
      ok: false,
      result: `the dump was written (${back.bytes} bytes, sha256 ${back.sha256}) but pg_restore could not list it: ${toc.stderr.trim() || 'no entries'}`,
    };
  }
  return {
    ok: true,
    before: null,
    after: { file: basename(path), bytes: back.bytes, sha256: back.sha256, entries },
    result: `backup of ${p.db}: ${basename(path)}, ${back.bytes} bytes, sha256 ${back.sha256}, ${entries} entries read back`,
  };
}
