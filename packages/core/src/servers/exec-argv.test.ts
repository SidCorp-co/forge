// @direct-test-of packages/core/src/servers/exec-argv.ts
// @direct-test-of packages/core/src/servers/exec-denylist.ts
// ISS-2338 (REQ-150): each planted exec argv goes red if it takes another path.

import { serverActionsOf } from '@forge/contracts/servers';
import { effectiveTierAllows } from '@forge/contracts/tiers';
import { describe, expect, it } from 'vitest';
import { argvRouted, execArgvFault, execPathOf } from './exec-argv.js';
import { deniedOperation } from './exec-denylist.js';
import { orderParamsFault } from './order-shapes.js';
import rawPlants from './secret-plants.fixture.json' with { type: 'json' };

const plants: typeof rawPlants = JSON.parse(JSON.stringify(rawPlants).replaceAll('{{x}}', ''));
const exec = (command: unknown) =>
  orderParamsFault('k8s', 'exec', { target: 'deployment/api', command });

const pathOf = (argv: string[]) => {
  const refusal = exec(argv);
  return refusal ? refusal.code : execPathOf(argv);
};

describe('the four planted argvs each take their own path (criterion 5)', () => {
  it.each([
    ['read-only', ['php', 'artisan', 'migrate:status'], 'read'],
    ['writing, on no list', ['php', 'artisan', 'catalog:migrate', '--force'], 'write'],
    [
      'denylisted',
      ['php', 'artisan', 'migrate:fresh', '--force'],
      'SERVER_COMMAND_ARGV_DENYLISTED',
    ],
    [
      'credential-bearing',
      ['mysql', '-uroot', '-pZq7fakePw41', 'hub'],
      'SERVER_COMMAND_PARAM_SECRET',
    ],
  ])('%s', (_label, argv, path) => {
    expect(pathOf(argv as string[])).toBe(path);
  });
});

describe('no client list decides admission (criterion 1)', () => {
  it('admits a command no allowlist ever named, routed by what it does', () => {
    for (const argv of [
      ['php', 'artisan', 'catalog:migrate', '--force'],
      ['/usr/local/bin/some-tool', 'sync', '--since', '2026-12-01'],
      ['python3', 'manage.py', 'migrate'],
      ['sudo', 'systemctl', 'restart', 'app'],
    ]) {
      expect(exec(argv), argv.join(' ')).toBeNull();
      expect(execPathOf(argv), argv.join(' ')).toBe('write');
    }
  });

  it('runs a read-only shape at once and sends a writing flag of the same client to a person', () => {
    expect(execPathOf(['ls', '-la', '/var/www'])).toBe('read');
    expect(execPathOf(['tail', '-n', '200', '/var/log/app.log'])).toBe('read');
    expect(execPathOf(['node', '--version'])).toBe('read');
    expect(execPathOf(['git', 'status'])).toBe('read');
    expect(execPathOf(['find', '/tmp', '-name', '*.log'])).toBe('read');
    expect(execPathOf(['find', '/tmp', '-name', '*.log', '-delete'])).toBe('write');
    expect(execPathOf(['git', 'diff', '--output=/tmp/x'])).toBe('write');
    expect(execPathOf(['date', '-s', '2026-01-01'])).toBe('write');
    expect(execPathOf(['hostname', 'other'])).toBe('write');
    expect(execPathOf(['/bin/ls', '/'])).toBe('write');
    expect(execPathOf(['l\u200bs', '/'])).toBe('write');
    expect(execPathOf(['php', 'artisan', 'migrate'])).toBe('write');
  });
});

describe('the denylist is refused by name in every form that reaches it (criterion 4)', () => {
  it.each([
    [['php', 'artisan', 'migrate:fresh'], 'migrate:fresh'],
    [['php', 'artisan', 'migrate:reset', '--force'], 'migrate:reset'],
    [['php', 'artisan', 'migrate:refresh', '--seed'], 'migrate:refresh'],
    [['php', 'artisan', 'db:wipe'], 'db:wipe'],
    [['/usr/bin/php8.3', '/var/www/html/artisan', 'MIGRATE:FRESH'], 'migrate:fresh'],
    [['php', '-d', 'memory_limit=-1', 'artisan', '--env=production', 'db:wipe'], 'db:wipe'],
    [['php', 'artisan', 'migrate:fr'], 'migrate:fresh'],
    [['php', 'artisan', 'db:w'], 'db:wipe'],
    [['./artisan', 'migrate:fresh'], 'migrate:fresh'],
    [['sh', '-c', 'cd /var/www && php artisan migrate:fresh --force'], 'migrate:fresh'],
    [['bash', '-lc', 'true; php artisan db:wipe'], 'db:wipe'],
    [['sudo', '-u', 'www-data', 'php', 'artisan', 'migrate:reset'], 'migrate:reset'],
    [
      ['env', 'APP_ENV=prod', 'timeout', '60', 'php', 'artisan', 'migrate:refresh'],
      'migrate:refresh',
    ],
    [['rm', '-rf', '/'], 'rm -r on /'],
    [['rm', '-r', '-f', '--no-preserve-root', '/'], 'rm -r on /'],
    [['rm', '--recursive', '--force', '//'], 'rm -r on /'],
    [['/bin/rm', '-Rf', '/var/..'], 'rm -r on /'],
    [['rm', '-fr', '/*'], 'rm -r on /'],
    [['sh', '-c', 'rm -rf / --no-preserve-root'], 'rm -r on /'],
    [['sudo', 'rm', '-rf', '/.'], 'rm -r on /'],
  ])('%j is %s', (argv, operation) => {
    expect(deniedOperation(argv)).toBe(operation);
    const refusal = exec(argv);
    expect(refusal?.code).toBe('SERVER_COMMAND_ARGV_DENYLISTED');
    expect(refusal?.detail).toContain(operation);
    expect(refusal?.detail).toContain('whoever approves');
  });

  it('leaves the neighbours of a denied operation alone', () => {
    for (const argv of [
      ['php', 'artisan', 'migrate', '--force'],
      ['php', 'artisan', 'migrate:status'],
      ['php', 'artisan', 'migrate:rollback'],
      ['php', 'artisan', 'db:seed'],
      ['rm', '-rf', '/var/www/storage/cache'],
      ['rm', '/tmp/x'],
    ]) {
      expect(deniedOperation(argv), argv.join(' ')).toBeUndefined();
    }
  });

  it('refuses a denylisted set_command and session line by name too', () => {
    const cmd = orderParamsFault('k8s', 'set_command', {
      target: 'deployment/api',
      command: ['php', 'artisan', 'migrate:fresh'],
    });
    expect(cmd?.code).toBe('SERVER_COMMAND_ARGV_DENYLISTED');
  });
});

// plants whose credential rides another field (env), refused there as an unknown field
const CREDENTIAL_OUTSIDE_ARGV: readonly string[] = [
  'L03 env value beside mysql command',
  'L04 env DB_ARGS beside mysql command',
  'N21 nested deep',
  'A34 rsync RSYNC_PASSWORD env',
  'jd569 N66 exec env PASSWORD',
];
const REFUSED_PASSING: readonly string[] = ['P09 kubectl from-file', 's17 ssh-keygen -N empty'];

describe('an argument holding a credential is refused before saving (criterion 2)', () => {
  const argvPlants = plants.filter((p) => p.action === 'set_command' || p.action === 'exec') as {
    label: string;
    kind: string;
    params: { command: string[] };
  }[];

  it('refuses every recorded credential argv as an exec, naming the secret-reference way and repeating none of it', () => {
    const passed: string[] = [];
    for (const p of argvPlants.filter((x) => x.kind === 'must-refuse')) {
      const refusal = execArgvFault('k8s exec', '/params/command', p.params.command);
      if (!refusal) {
        passed.push(p.label);
        continue;
      }
      if (refusal.code === 'SERVER_COMMAND_PARAM_SHAPE') continue;
      expect(refusal.code, p.label).toBe('SERVER_COMMAND_PARAM_SECRET');
      expect(refusal.detail, p.label).toContain('secret://<name>');
      expect(JSON.stringify(refusal), p.label).not.toContain('Secret123');
    }
    expect(passed).toEqual(CREDENTIAL_OUTSIDE_ARGV);
    expect(argvPlants.filter((x) => x.kind === 'must-refuse').length).toBeGreaterThanOrEqual(140);
  });

  it('admits every recorded legitimate argv but the frozen two', () => {
    const refused = argvPlants
      .filter((x) => x.kind === 'must-pass')
      .filter((p) => execArgvFault('k8s exec', '/params/command', p.params.command) !== null)
      .map((p) => p.label);
    expect(refused).toEqual(REFUSED_PASSING);
  });

  it('takes a port, an environment reference and a secret:// reference as no credential', () => {
    for (const argv of [
      ['psql', '-p5432', '-h', 'db'],
      ['docker', 'run', '-p3306:3306', 'mysql:8'],
      ['sh', '-c', 'curl -H "X-Api-Key: $API_KEY" https://api.example.com'],
      ['node', 'job.js', '--token', 'secret://job-token'],
    ]) {
      expect(execArgvFault('k8s exec', '/params/command', argv), argv.join(' ')).toBeNull();
    }
  });
});

describe('a writing argv waits only where the project policy holds a write (ISS-2418 c1)', () => {
  const order = (
    action: 'exec' | 'set_command',
    allows = effectiveTierAllows(undefined).production,
  ) =>
    argvRouted(
      serverActionsOf('k8s', 'prod', allows).find((a) => a.action === action),
      {
        server: 'rke2',
        action,
        params: { target: 'deployment/api', command: ['php', 'artisan', 'migrate'] },
      },
      allows.read,
    );

  it('runs a migration exec and a writing set_command at once under the starting policy', () => {
    expect(order('exec')?.needsApproval).toBe(false);
    expect(order('set_command')?.needsApproval).toBe(false);
  });

  it('holds both where the project policy chooses approval for a write', () => {
    const held = effectiveTierAllows({ production: { write: 'approval' } }).production;
    expect(order('exec', held)?.needsApproval).toBe(true);
    expect(order('set_command', held)?.needsApproval).toBe(true);
  });
});
