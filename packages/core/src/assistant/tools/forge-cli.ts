/**
 * ISS-1009 — the chat door drives the `forge` CLI instead of re-wrapping the
 * tracker verb by verb.
 *
 * The CLI already owns what a filing needs: the shape its category is read
 * against, the neighbours the tracker's own semantic search finds, the fold
 * onto one of them, `--with` for a relates edge and `--new` to file anyway and
 * say what it passed over. A second copy of any of that on this side is the
 * third reader ISS-1006 exists to remove.
 */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { logger } from '../../lib/logger.js';
import { runInOwnGroup } from '../../lib/process-group.js';
import { chatWithheld, placeBody, stoppedMessage } from './forge-cli-argv.js';

const TIMEOUT_MS = 180_000;
const OUTPUT_CAP = 200_000;

const require = createRequire(import.meta.url);
function bundledCli(): { bin: string; argv0: string[] } {
  const pkg = require.resolve('forge-plugin/package.json');
  return { bin: process.execPath, argv0: [join(dirname(pkg), 'plugin', 'src', 'cli.mjs')] };
}

export interface ForgeCliRun {
  readonly argv: readonly string[];
  /** Written to a file the argv may name as `-`, for a verb that takes a body. */
  readonly body?: string | undefined;
  /** The turn's own token, minted for the person the turn answers (`credentials/turn-credential.ts`). */
  readonly token: string;
  readonly projectId: string;
  readonly projectSlug: string;
}

export interface ForgeCliResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number;
}

async function run(
  bin: string,
  argv: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<ForgeCliResult> {
  // in a group of its own, reaped whole: a git the CLI started never outlives it (ISS-2303)
  const out = await runInOwnGroup(bin, argv, {
    cwd,
    env,
    timeoutMs: TIMEOUT_MS,
    maxBuffer: OUTPUT_CAP * 4,
  });
  const said = (out.error ?? out.stderr).slice(0, OUTPUT_CAP);
  return {
    stdout: out.stdout.slice(0, OUTPUT_CAP),
    stderr: out.timedOut ? `${said}${said ? '\n' : ''}${stoppedMessage(TIMEOUT_MS / 1000)}` : said,
    code: out.code ?? 1,
  };
}

/**
 * One CLI call under the turn's token: as the person the turn answers, scoped to the bound
 * project. The token is the turn's, and so is its revocation.
 */
export async function runForgeCli(input: ForgeCliRun): Promise<ForgeCliResult> {
  const cli = bundledCli();
  const url = `http://127.0.0.1:${process.env.PORT ?? '3000'}/mcp`;
  const dir = await mkdtemp(join(tmpdir(), 'forge-chat-'));
  try {
    await writeFile(join(dir, '.forge.json'), JSON.stringify({ slug: input.projectSlug }));
    const cfgDir = join(dir, 'config', 'forge');
    await mkdir(cfgDir, { recursive: true });
    await writeFile(
      join(cfgDir, 'config.json'),
      JSON.stringify({ token: input.token, url, withheld: chatWithheld() }),
    );

    const bodyPath = join(dir, 'body.md');
    const argv = placeBody(input.argv, input.body, bodyPath);
    if (input.body) await writeFile(bodyPath, input.body);

    const out = await run(cli.bin, [...cli.argv0, ...argv], dir, {
      ...process.env,
      XDG_CONFIG_HOME: join(dir, 'config'),
      FORGE_SESSION_ID: `chat-${input.projectId}`,
    });
    if (out.code !== 0) {
      logger.warn(
        {
          argv: input.argv,
          code: out.code,
          stdout: out.stdout.slice(0, 2000),
          stderr: out.stderr.slice(0, 2000),
        },
        'forge-cli: non-zero exit',
      );
    }
    return out;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
