// The one path a declared production read runs by (ISS-871, ISS-707), whoever asks: a room's
// session (`ops-read.ts`), a pipeline run (`run-reads.ts`) or a script schedule's ops call
// (`schedules/script-ops.ts`). Its arguments are checked against the declaration, its credential is
// the project secret the declaration names, read from the vault and handed to the box for that one
// process, a secret the vault does not hold refuses it by name before the box is asked, and what it
// printed is cut of every secret value and scrubbed by the asker's own scrubber before anyone reads it.

import {
  SUPPORT_BOX_CAPABILITIES,
  SUPPORT_READ_TIMEOUT_DEFAULT_MS,
  type SupportRead,
  type SupportReadResult,
  type SupportReadSecret,
} from '@forge/contracts/support';
import { boxLacks } from '../agent-sessions/index.js';
import { readProjectSecrets } from '../project-config/index.js';
import { onlineCapableDeviceIds, runOpsRead } from '../runners/index.js';
import { type ReadArgs, readArgv } from './ops-read-args.js';
import { no, type Outcome } from './outcome.js';

type SecretEnv = { ok: true; env: Record<string, string> } | Extract<Outcome<never>, { ok: false }>;

/**
 * The variables a read's process is handed: each declared secret's value, or the refusal naming
 * every ref the vault does not hold (or cannot decrypt) under `SUPPORT_READ_SECRET_MISSING`.
 */
export async function secretEnvOf(
  projectId: string,
  name: string,
  secrets: readonly SupportReadSecret[] | undefined,
): Promise<SecretEnv> {
  const declared = secrets ?? [];
  if (declared.length === 0) return { ok: true, env: {} };
  const got = await readProjectSecrets(
    projectId,
    declared.map((d) => d.secret),
  );
  if (!got.ok) {
    const refs = got.refs.map((r) => r.replace('secret://', '')).join(', ');
    const held = got.code === 'SECRET_VALUE_MISSING' ? 'do not hold' : 'hold but cannot decrypt';
    return no(
      'SUPPORT_READ_SECRET_MISSING',
      '/name',
      `${name} declares the project secret ${refs}, which this project's secrets ${held}; a holder of env.manage, or the project's master, writes it at PUT /api/projects/:id/variables/secrets/<scope>/<name>. Nothing ran.`,
    ) as Extract<Outcome<never>, { ok: false }>;
  }
  return {
    ok: true,
    env: Object.fromEntries(declared.map((d) => [d.env, got.values.get(d.secret) as string])),
  };
}

/**
 * The box a read asked outside a room runs on (a run's, a script's): one online box bound to the
 * project that runs a declared read, so any runner of the project serves it.
 */
export async function projectReadBox(projectId: string): Promise<Outcome<string>> {
  const need = SUPPORT_BOX_CAPABILITIES.reads;
  const online = await onlineCapableDeviceIds(projectId, undefined, {
    includeLimited: true,
    includeBelowFloor: true,
  });
  for (const deviceId of online) {
    const box = await boxLacks(deviceId, [need]);
    if (box && box.lacks.length === 0) return { ok: true, value: deviceId };
  }
  return no(
    'SUPPORT_READ_FAILED',
    '/name',
    online.length === 0
      ? 'no box bound to this project is online to run it'
      : `no online box bound to this project declares ${need}: its forge-runner predates it (\`forge-runner update\` on the box)`,
  );
}

/** `text` with every handed secret's value cut out, named by its variable. */
export function withoutSecrets(text: string, env: Record<string, string>): string {
  let out = text;
  for (const [name, value] of Object.entries(env)) {
    if (value) out = out.split(value).join(`[secret ${name}]`);
  }
  return out;
}

/**
 * Run `read` with `args` on the box `box` picks, for `projectId`: refused by name where an argument
 * does not fit, a secret is not held, no box can run it or the box could not; otherwise what it
 * printed, cut of its secrets and passed through `scrub`.
 */
export async function runDeclaredRead(input: {
  projectId: string;
  read: SupportRead;
  args: ReadArgs;
  box: () => Promise<Outcome<string>>;
  scrub: (text: string) => Promise<string>;
}): Promise<Outcome<SupportReadResult>> {
  const { read, scrub } = input;
  const argv = readArgv(read, input.args);
  if (!argv.ok) return argv;
  const env = await secretEnvOf(input.projectId, read.name, read.secrets);
  if (!env.ok) return env;
  const box = await input.box();
  if (!box.ok) return box;
  const ran = await runOpsRead({
    deviceId: box.value,
    projectId: input.projectId,
    name: read.name,
    argv: argv.value,
    timeoutMs: read.timeoutMs ?? SUPPORT_READ_TIMEOUT_DEFAULT_MS,
    ...(read.secrets ? { env: env.env } : {}),
  });
  if (!ran.ok) {
    // the box's words can name the program it could not run: scrubbed of the argv as of any secret
    const why = (await scrub(withoutSecrets(ran.why, env.env)))
      .split(read.argv[0] as string)
      .join(read.name);
    return no('SUPPORT_READ_FAILED', '/name', `${read.name} did not run: ${why}`);
  }
  return {
    ok: true,
    value: {
      ...ran.value,
      stdout: await scrub(withoutSecrets(ran.value.stdout, env.env)),
      stderr: await scrub(withoutSecrets(ran.value.stderr, env.env)),
    },
  };
}

/**
 * Run one forge-ops call that writes (REQ-80 BC-10: a compose target's env file, a deploy) on the
 * project's box, by the same path a declared read takes: its credential the declared project
 * secrets, set on that one process, and what it printed cut of each of them and of every value in
 * `cut` before core hands it on. The box is asked once; a write is never retried here.
 */
export async function runOpsCall(input: {
  projectId: string;
  name: string;
  argv: string[];
  secrets: readonly SupportReadSecret[];
  timeoutMs: number;
  cut: Record<string, string>;
}): Promise<{ ok: true; value: SupportReadResult } | { ok: false; why: string }> {
  const env = await secretEnvOf(input.projectId, input.name, input.secrets);
  if (!env.ok) return { ok: false, why: env.refusals.map((r) => r.detail).join('; ') };
  const box = await projectReadBox(input.projectId);
  if (!box.ok) return { ok: false, why: box.refusals.map((r) => r.detail).join('; ') };
  const hidden = { ...input.cut, ...env.env };
  const ran = await runOpsRead({
    deviceId: box.value,
    projectId: input.projectId,
    name: input.name,
    argv: input.argv,
    timeoutMs: input.timeoutMs,
    env: env.env,
  });
  if (!ran.ok) return { ok: false, why: withoutSecrets(ran.why, hidden) };
  return {
    ok: true,
    value: {
      ...ran.value,
      stdout: withoutSecrets(ran.value.stdout, hidden),
      stderr: withoutSecrets(ran.value.stderr, hidden),
    },
  };
}
