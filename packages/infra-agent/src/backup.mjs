// A database backup that proves itself (ISS-1847, REQ-126 BC-9): the dump is streamed to a file on
// the ops machine while its size and sha256 are counted, then read back from disk and its table of
// contents listed. The answer is the size, the sha256 and the entry count; the dump itself never
// leaves the machine. The dump runs as a database user inside the workload, or (backup-network.mjs) from a
// pinned client image that is handed the app's own database URL without it ever being written down.

import { closeSync, mkdirSync, openSync, readSync, renameSync, rmSync } from 'node:fs';
import { basename, join } from 'node:path';
import { scrub } from './scrub.mjs';
import { AgentRefusal, paramsOf, targetAllowed } from './params.mjs';

export const BACKUP_PARAMS = {
  target: ['name', true],
  db: ['name', true],
  user: ['name', false],
};

const K8S_BACKUP_PARAMS = { ...BACKUP_PARAMS, target: ['workload', true] };
export const backupParamsOf = (kind, params) =>
  paramsOf('backup_db', params, kind === 'k8s' ? K8S_BACKUP_PARAMS : BACKUP_PARAMS);

const MAGIC = 'PGDMP';

function headOf(path) {
  let fd;
  try {
    fd = openSync(path, 'r');
    const buf = Buffer.alloc(400);
    return buf.subarray(0, readSync(fd, buf, 0, 400, 0)).toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** `dump` replaces the dump command of a network dump; the file is renamed to its name only once it is a custom-format dump. */
export async function backupDb(ctx, { exec, execStdin, dump: own, secrets = [], probed = false }) {
  const p = backupParamsOf(ctx.server.kind, ctx.params);
  targetAllowed(ctx.server, p.target);
  if (!ctx.server.backupDir) {
    throw new AgentRefusal(
      'AGENT_BACKUP_DIR_UNSET',
      `${ctx.server.name} has no backupDir in this agent's config, so there is nowhere to keep a dump`,
    );
  }
  if (!own && !probed) {
    const tool = await ctx.run(exec.file, [...exec.args, 'pg_dump', '--version'], { env: exec.env });
    if (tool.code !== 0) {
      throw new AgentRefusal(
        'AGENT_BACKUP_TOOL_MISSING',
        `${p.target} has no pg_dump (exit ${tool.code}: ${scrub(tool.stderr.trim() || tool.stdout.trim() || 'no message', secrets)}); a database it reaches over the network is dumped only where the machine declares backupNetwork`,
      );
    }
  }
  mkdirSync(ctx.server.backupDir, { recursive: true, mode: 0o700 });
  const stamp = ctx.now().toISOString().replace(/[:.]/g, '-');
  const path = join(ctx.server.backupDir, `${ctx.server.name}-${p.db}-${stamp}.dump`);
  const partial = `${path}.partial`;
  const argv = own ?? { file: exec.file, args: [...exec.args, 'pg_dump', '-U', p.user ?? 'postgres', '-Fc', p.db], env: exec.env };
  const dump = await ctx.toFile(argv.file, argv.args, partial, { env: argv.env });
  if (dump.code !== 0 || dump.bytes === 0 || !headOf(partial).startsWith(MAGIC)) {
    const said = dump.stderr.trim() || (headOf(partial).startsWith(MAGIC) ? '' : headOf(partial).trim());
    rmSync(partial, { force: true });
    throw new AgentRefusal(
      'AGENT_BACKUP_DUMP_FAILED',
      `pg_dump of ${p.db} failed (exit ${dump.code}, ${dump.bytes} bytes written, none kept): ${scrub(said || 'it printed nothing', secrets)}`,
    );
  }
  renameSync(partial, path);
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
      result: `the dump was written (${back.bytes} bytes, sha256 ${back.sha256}) but pg_restore could not list it: ${scrub(toc.stderr.trim() || 'no entries', secrets)}`,
    };
  }
  return {
    ok: true,
    before: null,
    after: { file: basename(path), bytes: back.bytes, sha256: back.sha256, entries },
    result: `backup of ${p.db}: ${basename(path)}, ${back.bytes} bytes, sha256 ${back.sha256}, ${entries} entries read back`,
  };
}
