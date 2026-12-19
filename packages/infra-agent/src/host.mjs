// The host executor (ISS-1847, REQ-126 BC-4, BC-5): named commands against the services of a plain
// host such as sidcorpserver04, either a systemd unit or a docker container the host's operator
// listed. The machine's config says how it is reached (`exec`): "local" where the agent runs on the
// host itself, or "ssh" with the address, login and key FILE of the host; the key is never in the
// config and never leaves this machine. Every command is one argv built from checked parameters; over
// ssh each part is single-quoted for the remote shell, so a parameter can never become a shell line.
// Targets are `systemd:<unit>` or `docker:<container>` (a bare name is a systemd unit) and must be
// listed in the machine's `targets`, exactly as the other executors hold their allow-list.

import { dockerActions } from './docker.mjs';
import { childEnv } from './exec.mjs';
import { AgentRefusal, paramsOf, targetAllowed, unsupported } from './params.mjs';
import { namedRead, scriptDeploy } from './scripts.mjs';
import { tailChars } from './scrub.mjs';

const SERVICE_PROPERTIES = 'ActiveState,SubState,NRestarts,ActiveEnterTimestamp,MainPID,Result';

/** The target as { via, name }: `systemd:nginx.service`, `docker:hub-api`, or a bare unit name. */
export function hostTargetOf(target) {
  const m = /^(systemd|docker):(.+)$/.exec(target);
  const via = m ? m[1] : 'systemd';
  const name = m ? m[2] : target;
  return { via, name };
}

const quoted = (part) => `'${String(part).replaceAll("'", "'\\''")}'`;

/** The `exec` of a host machine, or a refusal naming what its config lacks. */
function execOf(server) {
  const e = server.exec;
  if (!e) {
    throw new AgentRefusal(
      'AGENT_HOST_EXEC_NOT_CONFIGURED',
      `${server.name} lists no way to run commands on this agent's host; its config needs { "exec": { "mode": "local" } } or { "exec": { "mode": "ssh", "address": "...", "login": "...", "keyFile": "..." } }`,
    );
  }
  return e;
}

/** `run` for the host: the process itself where local, an ssh to the host with every part quoted where remote. */
export function hostRunner(ctx) {
  const e = execOf(ctx.server);
  if (e.mode === 'local') {
    return (file, args, opts = {}) => ctx.run(file, args, { ...opts, env: childEnv() });
  }
  return (file, args, opts = {}) => {
    const remote = [...(e.sudo ? ['sudo', '-n'] : []), file, ...args].map(quoted).join(' ');
    const ssh = [
      '-i', e.keyFile,
      '-p', String(e.port ?? 22),
      '-o', 'BatchMode=yes',
      '-o', 'IdentitiesOnly=yes',
      '-o', 'StrictHostKeyChecking=yes',
      '-o', 'ConnectTimeout=10',
      '-l', e.login,
      e.address,
      remote,
    ];
    return ctx.run('ssh', ssh, { ...opts, env: childEnv() });
  };
}

const parseShow = (stdout) =>
  Object.fromEntries(
    stdout
      .split('\n')
      .map((line) => line.split(/=(.*)/s))
      .filter(([k]) => k),
  );

async function unitState(run, unit) {
  const r = await run('systemctl', ['show', unit, `--property=${SERVICE_PROPERTIES}`, '--no-pager']);
  if (r.code !== 0) {
    throw new AgentRefusal('AGENT_TARGET_UNREADABLE', `systemctl could not show ${unit}: ${(r.stderr || r.stdout).trim()}`);
  }
  const s = parseShow(r.stdout);
  return {
    state: s.ActiveState ?? 'unknown',
    subState: s.SubState ?? null,
    restarts: Number(s.NRestarts ?? 0),
    startedAt: s.ActiveEnterTimestamp || null,
    mainPid: Number(s.MainPID ?? 0),
    running: s.ActiveState === 'active',
  };
}

const T = { target: ['hostTarget', true] };
const LOGS = { ...T, tail: ['tail', false], since: ['since', false] };

/** The docker executor over the host's own transport, for a `docker:` target. */
function viaDocker(ctx, action, name) {
  const scoped = {
    ...ctx,
    server: { ...ctx.server, targets: [name], host: undefined, context: undefined },
    params: { ...ctx.params, target: name },
    run: hostRunner(ctx),
  };
  return dockerActions[action](scoped);
}

function systemdActions() {
  return {
    async status(ctx, unit, run) {
      const s = await unitState(run, unit);
      return { ok: true, after: s, result: `${unit}: ${s.state} (${s.subState}), ${s.restarts} restarts, since ${s.startedAt ?? 'unknown'}` };
    },
    async logs(ctx, unit, run) {
      const p = paramsOf('logs', ctx.params, LOGS);
      const args = ['-u', unit, '-n', String(p.tail ?? 100), '--no-pager', ...(p.since ? [`--since=-${p.since}`] : [])];
      const r = await run('journalctl', args);
      return { ok: true, result: tailChars(`${r.stdout}${r.stderr}`.trim() || '(no log lines)', 3800) };
    },
    async restart(ctx, unit, run) {
      const before = await unitState(run, unit);
      const r = await run('systemctl', ['restart', unit], { timeoutMs: 90_000 });
      if (r.code !== 0) {
        return { ok: false, before, result: `systemctl restart ${unit} exited ${r.code}: ${(r.stderr || r.stdout).trim()}` };
      }
      const after = await unitState(run, unit);
      return {
        ok: after.running,
        before,
        after,
        result: after.running
          ? `${unit} restarted: started ${before.startedAt} -> ${after.startedAt}`
          : `${unit} did not come back active (${after.state})`,
      };
    },
  };
}

const SYSTEMD = systemdActions();
const SUPPORTED = ['status', 'logs', 'restart'];

/**
 * The params with the service's own target where none was given: a service holding one target is
 * that target; one holding several is refused naming them, so the order says which.
 */
function withOwnTarget(action, ctx) {
  if (ctx.params.target !== undefined) return ctx.params;
  const held = ctx.server.targets ?? [];
  if (held.length === 1) return { ...ctx.params, target: held[0] };
  throw new AgentRefusal(
    'AGENT_PARAM_INVALID',
    `${action} needs "target": ${ctx.server.service ?? ctx.server.name} holds ${held.length} targets (${held.join(', ')}); order one of them`,
  );
}

function hostAction(action) {
  return async (ctx) => {
    const p = paramsOf(action, withOwnTarget(action, ctx), action === 'logs' ? LOGS : T);
    const { via, name } = hostTargetOf(targetAllowed(ctx.server, p.target));
    if (via === 'docker') return viaDocker(ctx, action, name);
    return SYSTEMD[action](ctx, name, hostRunner(ctx));
  };
}

export const hostActions = {
  status: hostAction('status'),
  logs: hostAction('logs'),
  restart: hostAction('restart'),
  // a host deploys only by the operator's script, and reads only by the operator's named reads
  async deploy(ctx) {
    if (ctx.params.script === undefined) {
      throw new AgentRefusal('AGENT_PARAM_INVALID', `deploy on a host machine needs "script": the name of a deploy script this agent lists for ${ctx.server.service ?? ctx.server.name}`);
    }
    return scriptDeploy(ctx, hostRunner(ctx));
  },
  read: (ctx) => namedRead(ctx, hostRunner(ctx)),
  ...Object.fromEntries(
    ['events', 'metrics', 'set_env', 'set_command', 'backup_db', 'rollback'].map((a) => [
      a,
      async () => {
        throw unsupported('host', a);
      },
    ]),
  ),
};

export const HOST_SUPPORTED_ACTIONS = SUPPORTED;
