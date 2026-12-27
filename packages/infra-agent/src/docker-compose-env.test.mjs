// @direct-test-of packages/infra-agent/src/docker.mjs
// @direct-test-of packages/infra-agent/src/params.mjs

import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dockerActions } from './docker.mjs';

const LABELS = {
  'com.docker.compose.project': 'epod',
  'com.docker.compose.service': 'api',
  'com.docker.compose.project.working_dir': '/srv/epod',
  'com.docker.compose.project.config_files': '/srv/epod/compose.yml',
};
const inspectJson = JSON.stringify([{ State: { Status: 'running', Running: true, StartedAt: 't', Health: null }, RestartCount: 0, Image: 'sha256:aaaaaaaaaaaaaaaaaaaaaaaa', Config: { Image: 'registry.test/epod/api:v1.0.0' } }]);

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'forge-infra-env-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const OVERRIDE = () => join(dir, 'epod-api.override.json');

function ctxOf(action, params, { fail = null, server = {}, retained = 'sha256:bbbbbbbbbbbbbbbbbbbbbbbb', labels = LABELS } = {}) {
  const log = [];
  const run = async (file, args) => {
    log.push([file, ...args]);
    if (args[0] === 'inspect' && args.includes('--format')) return { code: 0, stdout: JSON.stringify(labels), stderr: '' };
    // once a rollback brought the service up, the container runs the retained image
    const up = args[0] === 'inspect' && log.some((a) => a.includes('up') && a.includes('never'));
    if (args[0] === 'inspect') return { code: 0, stdout: up ? inspectJson.replace('sha256:aaaaaaaaaaaaaaaaaaaaaaaa', retained) : inspectJson, stderr: '' };
    if (args[0] === 'image') return { code: 0, stdout: `${retained}\n`, stderr: '' };
    if (fail && args.includes(fail)) return { code: 1, stdout: '', stderr: `${fail} broke` };
    return { code: 0, stdout: '', stderr: '' };
  };
  return {
    log,
    ctx: {
      server: { name: 'epod', kind: 'docker', environment: 'prod', targets: ['epod-api'], scope: { composeProject: 'epod' }, envDir: dir, ...server },
      mode: 'immediate',
      env: {},
      params: { target: 'epod-api', ...params },
      run,
      now: () => new Date(0),
    },
  };
}
const composeArgs = (log, verb) => log.find((a) => a[1] === 'compose' && a.includes(verb));

describe('docker set_env: a compose service takes an environment through the agent’s own override file', () => {
  it('writes the values to a 0600 file, recreates the service with it, and reports names only', async () => {
    const { ctx, log } = ctxOf('set_env', { env: { LOG_LEVEL: 'debug', DB_PASSWORD: 'hunter2hunter2' } });
    const out = await dockerActions.set_env(ctx);
    expect(out.ok).toBe(true);
    expect(JSON.parse(readFileSync(OVERRIDE(), 'utf8'))).toEqual({ services: { api: { environment: { LOG_LEVEL: 'debug', DB_PASSWORD: 'hunter2hunter2' } } } });
    expect(statSync(OVERRIDE()).mode & 0o777).toBe(0o600);
    const up = composeArgs(log, 'up');
    expect(up.slice(up.indexOf('-f'))).toEqual(['-f', '/srv/epod/compose.yml', '-f', OVERRIDE(), 'up', '-d', '--no-deps', 'api']);
    const said = JSON.stringify(out);
    expect(said).toContain('LOG_LEVEL');
    expect(said).not.toMatch(/hunter2|DB_PASSWORD/);
  });

  it('keeps what an earlier call set, escapes a dollar sign, and reads it back unescaped', async () => {
    await dockerActions.set_env(ctxOf('set_env', { env: { A: 'one$two' } }).ctx);
    expect(readFileSync(OVERRIDE(), 'utf8')).toContain('one$$two');
    await dockerActions.set_env(ctxOf('set_env', { env: { B: 'x' } }).ctx);
    const env = JSON.parse(readFileSync(OVERRIDE(), 'utf8')).services.api.environment;
    expect(env).toEqual({ A: 'one$$two', B: 'x' });
  });

  it('leaves the file as it was when the service does not come up', async () => {
    await dockerActions.set_env(ctxOf('set_env', { env: { A: '1' } }).ctx);
    const was = readFileSync(OVERRIDE(), 'utf8');
    const out = await dockerActions.set_env(ctxOf('set_env', { env: { A: '2' } }, { fail: 'up' }).ctx);
    expect(out.ok).toBe(false);
    expect(readFileSync(OVERRIDE(), 'utf8')).toBe(was);
    await dockerActions.set_env(ctxOf('set_env', { env: { Z: '1' } }, { fail: 'up', server: { envDir: join(dir, 'fresh') } }).ctx);
    expect(existsSync(join(dir, 'fresh', 'epod-api.override.json'))).toBe(false);
  });

  it('refuses by name: a machine without envDir, an unscoped machine, a target not listed, a bad env', async () => {
    await expect(dockerActions.set_env(ctxOf('set_env', { env: { A: '1' } }, { server: { envDir: undefined } }).ctx)).rejects.toThrow(/AGENT_ENV_DIR_UNSET/);
    await expect(dockerActions.set_env(ctxOf('set_env', { env: { A: '1' } }, { server: { scope: undefined } }).ctx)).rejects.toThrow(/AGENT_ACTION_UNSUPPORTED/);
    await expect(dockerActions.set_env(ctxOf('set_env', { target: 'other', env: { A: '1' } }).ctx)).rejects.toThrow(/AGENT_TARGET_NOT_ALLOWED/);
    await expect(dockerActions.set_env(ctxOf('set_env', { env: { 'bad name': '1' } }).ctx)).rejects.toThrow(/AGENT_PARAM_INVALID/);
    await expect(dockerActions.set_env(ctxOf('set_env', {}).ctx)).rejects.toThrow(/AGENT_PARAM_INVALID/);
    expect(existsSync(OVERRIDE())).toBe(false);
  });
});

describe('docker deploy at a version, and rollback to the image it kept', () => {
  it('pins repo:vX.Y.Z in the override, keeps the replaced image, pulls and brings up with it', async () => {
    const { ctx, log } = ctxOf('deploy', { version: 'v1.4.2' });
    const out = await dockerActions.deploy(ctx);
    expect(out.ok).toBe(true);
    expect(out.result).toContain('at v1.4.2');
    expect(JSON.parse(readFileSync(OVERRIDE(), 'utf8')).services.api.image).toBe('registry.test/epod/api:v1.4.2');
    const verbs = log.filter((a) => a[1] === 'tag' || (a[1] === 'compose' && (a.includes('pull') || a.includes('up')))).map((a) => (a[1] === 'compose' ? (a.includes('pull') ? 'pull' : 'up') : 'tag'));
    expect(verbs).toEqual(['tag', 'pull', 'up']);
    expect(composeArgs(log, 'pull')).toContain(OVERRIDE());
  });

  it.each(['2024-12-01.3', 'release_7', '1.2', 'v1.4.2-rc.1', 'V1.4.2', 'a'.repeat(128), '3f2a9c1'])('takes the valid image tag %j, pins it and rolls back to what it replaced', async (version) => {
    const { ctx } = ctxOf('deploy', { version });
    const out = await dockerActions.deploy(ctx);
    expect(out.ok).toBe(true);
    expect(JSON.parse(readFileSync(OVERRIDE(), 'utf8')).services.api.image).toBe(`registry.test/epod/api:${version}`);
    const back = ctxOf('rollback', {});
    expect((await dockerActions.rollback(back.ctx)).ok).toBe(true);
  });

  it.each(['latest', 'v1.4.2 ', ' v1', '.hidden', '-x', 'a b', 'a'.repeat(129), 'a:b', 'a/b', 'Bearer abc', 'pw=hunter2', '', 4, null])('refuses %j naming the tag grammar, and runs nothing', async (version) => {
    const { ctx, log } = ctxOf('deploy', { version });
    await expect(dockerActions.deploy(ctx)).rejects.toThrow(/AGENT_PARAM_INVALID.*image tag.*letters, digits, _ \. -.*not latest/);
    expect(log.filter((a) => a[1] === 'compose' || a[1] === 'tag')).toEqual([]);
  });

  it('refuses a versioned deploy on a machine with no envDir, and does not change the pin when the pull fails', async () => {
    await expect(dockerActions.deploy(ctxOf('deploy', { version: 'v1.0.1' }, { server: { envDir: undefined } }).ctx)).rejects.toThrow(/AGENT_ENV_DIR_UNSET/);
    const out = await dockerActions.deploy(ctxOf('deploy', { version: 'v1.0.1' }, { fail: 'pull' }).ctx);
    expect(out.ok).toBe(false);
    expect(existsSync(OVERRIDE())).toBe(false);
  });

  it('a plain deploy afterwards lets the compose file’s tag rule again and keeps the environment', async () => {
    await dockerActions.set_env(ctxOf('set_env', { env: { A: '1' } }).ctx);
    await dockerActions.deploy(ctxOf('deploy', { version: 'v2.0.0' }).ctx);
    expect(JSON.parse(readFileSync(OVERRIDE(), 'utf8')).services.api).toEqual({ environment: { A: '1' }, image: 'registry.test/epod/api:v2.0.0' });
    await dockerActions.deploy(ctxOf('deploy', {}).ctx);
    expect(JSON.parse(readFileSync(OVERRIDE(), 'utf8')).services.api).toEqual({ environment: { A: '1' } });
  });

  it('a set_env after a versioned deploy keeps the pinned image', async () => {
    await dockerActions.deploy(ctxOf('deploy', { version: 'v2.0.0' }).ctx);
    await dockerActions.set_env(ctxOf('set_env', { env: { A: '1' } }).ctx);
    expect(JSON.parse(readFileSync(OVERRIDE(), 'utf8')).services.api.image).toBe('registry.test/epod/api:v2.0.0');
  });

  it('a rollback runs the retained image with the override still in the compose argv', async () => {
    await dockerActions.deploy(ctxOf('deploy', { version: 'v2.0.0' }).ctx);
    const { ctx, log } = ctxOf('rollback', {});
    const out = await dockerActions.rollback(ctx);
    expect(out.ok).toBe(true);
    const up = composeArgs(log, 'up');
    expect(up).toContain(OVERRIDE());
    expect(up).toContain('never');
  });

  it('a rollback with nothing retained is refused by name', async () => {
    const { ctx } = ctxOf('rollback', {}, { retained: '' });
    await expect(dockerActions.rollback(ctx)).rejects.toThrow(/AGENT_NO_RETAINED_IMAGE/);
  });
});

describe('compose actions pass the project’s own env file (the label com.docker.compose.project.environment_file)', () => {
  const ENV_LABEL = 'com.docker.compose.project.environment_file';
  const withEnv = (value) => ({ labels: { ...LABELS, [ENV_LABEL]: value } });
  const HEAD = ['docker', 'compose', '-p', 'epod', '--project-directory', '/srv/epod'];
  const touch = (name, body = 'AI_BASE_URL=http://secret.invalid\n') => {
    const f = join(dir, name);
    writeFileSync(f, body);
    return f;
  };

  it('one path goes before the -f flags, on pull, up, and set_env', async () => {
    const env = touch('prod.env');
    const a = ctxOf('deploy', {}, withEnv(env));
    await dockerActions.deploy(a.ctx);
    expect(a.log).toContainEqual([...HEAD, '--env-file', env, '-f', '/srv/epod/compose.yml', 'pull', 'api']);
    expect(a.log).toContainEqual([...HEAD, '--env-file', env, '-f', '/srv/epod/compose.yml', 'up', '-d', '--no-deps', 'api']);
    const b = ctxOf('set_env', { env: { A: '1' } }, withEnv(env));
    await dockerActions.set_env(b.ctx);
    expect(composeArgs(b.log, 'up')).toEqual([...HEAD, '--env-file', env, '-f', '/srv/epod/compose.yml', '-f', OVERRIDE(), 'up', '-d', '--no-deps', 'api']);
  });

  it('a rollback carries it too', async () => {
    const env = touch('prod.env');
    await dockerActions.deploy(ctxOf('deploy', { version: 'v2.0.0' }, withEnv(env)).ctx);
    const { ctx, log } = ctxOf('rollback', {}, withEnv(env));
    await dockerActions.rollback(ctx);
    const up = composeArgs(log, 'up');
    expect(up.slice(0, 8)).toEqual([...HEAD, '--env-file', env]);
  });

  it('two paths each get their own --env-file, in label order', async () => {
    const a = touch('a.env');
    const b = touch('b.env');
    const { ctx, log } = ctxOf('deploy', {}, withEnv(`${a},${b}`));
    await dockerActions.deploy(ctx);
    expect(log).toContainEqual([...HEAD, '--env-file', a, '--env-file', b, '-f', '/srv/epod/compose.yml', 'pull', 'api']);
  });

  it('no label keeps today’s argv: compose reads the project directory’s .env itself', async () => {
    const { ctx, log } = ctxOf('deploy', {});
    await dockerActions.deploy(ctx);
    expect(log).toContainEqual([...HEAD, '-f', '/srv/epod/compose.yml', 'pull', 'api']);
    expect(JSON.stringify(log)).not.toContain('--env-file');
  });

  it('a listed path that is absent is refused by name even while another exists, and runs no compose', async () => {
    const here = touch('here.env');
    const gone = join(dir, 'gone.env');
    const { ctx, log } = ctxOf('deploy', {}, withEnv(`${gone},${here}`));
    await expect(dockerActions.deploy(ctx)).rejects.toThrow(new RegExp(`AGENT_COMPOSE_ENV_FILE_MISSING.*${gone} does not exist`));
    expect(log.filter((a) => a[1] === 'compose')).toEqual([]);
  });

  it('when none of the listed paths exist it is refused by name, naming the path, and runs no compose', async () => {
    const gone = join(dir, 'gone.env');
    const { ctx, log } = ctxOf('deploy', {}, withEnv(gone));
    await expect(dockerActions.deploy(ctx)).rejects.toThrow(new RegExp(`AGENT_COMPOSE_ENV_FILE_MISSING.*${gone}`));
    expect(log.filter((a) => a[1] === 'compose')).toEqual([]);
  });

  it('a path with a space is one argument, and the file contents never appear in the result', async () => {
    const env = touch('my prod.env', 'AI_KEY=hunter2hunter2\n');
    const { ctx, log } = ctxOf('deploy', {}, withEnv(env));
    const out = await dockerActions.deploy(ctx);
    expect(log).toContainEqual([...HEAD, '--env-file', env, '-f', '/srv/epod/compose.yml', 'pull', 'api']);
    expect(JSON.stringify(out)).not.toContain('hunter2');
  });
});
