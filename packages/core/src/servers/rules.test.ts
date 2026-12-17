import { SERVER_APPROVAL_ACTIONS, serverActionsOf } from '@forge/contracts/servers';
import { describe, expect, it } from 'vitest';
import { deployVersionRefusal, otherProjectRefusal, undeclaredRefusal } from './rules.js';

describe('a command addresses only its own project’s declared machines', () => {
  it('refuses a project that declared none, naming the rule (BC-2)', () => {
    expect(undeclaredRefusal('catalog', 0)?.code).toBe('SERVER_PROJECT_UNDECLARED');
    expect(undeclaredRefusal('catalog', 1)).toBeNull();
  });

  it('refuses another project’s machine naming the machine and both projects (BC-3)', () => {
    const owner = { name: 'hub-api', projectId: 'p-hub', projectSlug: 'hub' };
    const refusal = otherProjectRefusal(owner, 'p-cat', 'catalog');
    expect(refusal?.code).toBe('SERVER_OF_OTHER_PROJECT');
    expect(refusal?.detail).toContain('hub-api');
    expect(refusal?.detail).toContain('hub');
    expect(refusal?.detail).toContain('catalog');
    expect(otherProjectRefusal(owner, 'p-hub', 'hub')).toBeNull();
  });
});

describe('what a machine allows', () => {
  it('reads at once everywhere; a write waits for approval on prod only', () => {
    const dev = serverActionsOf('k8s', 'dev');
    const prod = serverActionsOf('k8s', 'prod');
    expect(dev.filter((a) => !a.writes).every((a) => !a.needsApproval)).toBe(true);
    expect(prod.filter((a) => !a.writes).every((a) => !a.needsApproval)).toBe(true);
    const ordinary = (a: { action: string }) =>
      !SERVER_APPROVAL_ACTIONS.some((x) => x === a.action);
    expect(dev.filter((a) => a.writes && ordinary(a)).every((a) => !a.needsApproval)).toBe(true);
    expect(prod.filter((a) => a.writes).every((a) => a.needsApproval)).toBe(true);
    expect(prod.some((a) => a.action === 'set_command')).toBe(true);
  });

  it('exec, delete_pod, scale and delete wait for approval on dev too', () => {
    const dev = serverActionsOf('k8s', 'dev');
    for (const action of SERVER_APPROVAL_ACTIONS) {
      expect(dev.find((a) => a.action === action)?.needsApproval, action).toBe(true);
    }
  });

  it('offers a plain host no workload edit', () => {
    expect(serverActionsOf('host', 'dev').some((a) => a.action === 'set_command')).toBe(false);
  });
});

describe('a deploy that names a version takes only v<digits>.<digits>.<digits>', () => {
  it('refuses a tag of another shape by name, and passes a valid or absent one', () => {
    for (const bad of ['1.4.2', 'v1.4', 'v1.4.2-rc.1', 'latest', 'v01.4.2', 4, null]) {
      const refusal = deployVersionRefusal('docker', 'deploy', { version: bad });
      expect(refusal?.code, String(bad)).toBe('SERVER_COMMAND_VERSION_INVALID');
      expect(refusal?.detail.split(/\s+/).length).toBeLessThanOrEqual(20);
    }
    expect(deployVersionRefusal('docker', 'deploy', { version: 'v1.4.2' })).toBeNull();
    expect(deployVersionRefusal('docker', 'deploy', {})).toBeNull();
    expect(deployVersionRefusal('docker', 'restart', { version: 'latest' })).toBeNull();
    expect(deployVersionRefusal('k8s', 'deploy', { image: 'x:1' })).toBeNull();
  });
});

describe('a parameter value that is a credential is refused whatever its name (BC-8, ISS-1847 c8)', () => {
  it('refuses a connection string with a password, a key, a token; passes plain values', async () => {
    const { secretValueIn } = await import('./rules.js');
    const bad = {
      DATABASE_URL: 'postgres://app:s3cr3tPw@db.internal:5432/app',
      KEY: '-----BEGIN RSA PRIVATE KEY-----\nabc',
      T: 'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
      R: 'Zk3jQp9XaLmN2vB7cT5wYh8RdF4uEs6G',
      REDIS: 'redis://:hunter2@cache.internal:6379/0',
      FLAGS: '--port 5432 --password=hunter2',
      FLAG_SPACED: 'psql --password hunter2 -h db',
      CMD: 'PGPASSWORD=hunter2 pg_dump app',
      CMD_AFTER: 'cd /srv && export API_TOKEN=abc123 && run',
      LIBPQ: 'host=db.internal port=5432 user=app password=Secret123 dbname=app',
      LIBPQ_QUOTED: "host=db user=app password='my secret' dbname=app",
      MYSQL_GLUED: 'mysql -uroot -pSecret123 db',
      MYSQLDUMP_GLUED: 'mysqldump -h db -u app -pS3cret app',
      BARE_UPPER: 'PASSWORD=hunter2',
      BARE_LOWER: 'password=hunter2',
      BARE_EXPORT: 'export PASSWORD=hunter2; run',
      PASS_KEY: 'pass=hunter2',
      PASS_LIBPQ: 'host=db user=app pass=Secret123 dbname=app',
      MYSQL_DIGITS: 'mysql -uroot -p123456 db',
    };
    for (const [k, v] of Object.entries(bad)) {
      const hit = secretValueIn({ env: { [k]: v } }, '/params');
      expect(hit?.where, k).toBe(`/params/env/${k}`);
    }
    const ok = {
      DATABASE_URL: 'postgres://db.internal:5432/app',
      DIGEST: 'a'.repeat(64),
      IMAGE: 'registry.example/app/hub-api:v1.4.2',
      LEVEL: 'debug',
      REDIS_URL: 'redis://cache.internal:6379/0',
      BY_FILE: '--password-file=/run/secrets/db',
      BY_REF: 'PGPASSWORD=$DB_PASSWORD pg_dump app',
      BY_PATH: 'TOKEN_FILE=/run/secrets/token run',
      PLAIN: 'LOG_LEVEL=debug NODE_ENV=production run',
      OPT: '--password-stdin',
      PW_FILE_FLAG: 'mysql --password-file=/run/secrets/pw db',
      MYSQL_PROMPT: 'mysql -uroot -p db',
      MYSQL_PROMPT_END: 'mysql -u root -p',
      PORT_SPACED: 'psql -h db -p 5432 app',
      PORT_GLUED: 'psql -h db -p5432 app',
      LIBPQ_NO_PW: 'host=db.internal port=5432 user=app dbname=app',
      LIBPQ_REF: 'host=db user=app password=$DB_PASSWORD dbname=app',
      BARE_REF: 'PASSWORD=$DB_PASSWORD run',
      BARE_FILE: 'PASSWORD_FILE=/run/secrets/pw run',
      BARE_PATH: 'password_path=/run/secrets/pw run',
      TAR: 'tar -pxf backup.tar',
      MKDIR: 'mkdir -p /srv/app',
      CP: 'cp -p a b',
      SSH: 'ssh -p 2222 host',
      PASS_REF: 'pass=$REF',
      PASSENGER: 'PASSENGER_APP=x run',
    };
    expect(secretValueIn({ env: ok }, '/params')).toBeNull();
  });

  it('judges the whole order: a glued mysql password given as separate arguments is refused', async () => {
    const { secretValueIn } = await import('./rules.js');
    const bad: Record<string, unknown>[] = [
      { command: ['mysql', '-uroot', '-pSecret123', 'db'] },
      { command: ['mysqldump', '-uroot', '-pSecret123', 'db'] },
      { command: ['mysql', '-uroot', '-p123456', 'db'] },
      { command: ['mariadb', '-u', 'root', '-pS3cret'] },
      { command: ['mysql', '-u', 'root'], env: { OPTS: '-uroot -pSecret123' } },
    ];
    for (const params of bad) {
      expect(secretValueIn(params, '/params')?.rule, JSON.stringify(params)).toBe(
        'glued password flag',
      );
    }
    const ok: Record<string, unknown>[] = [
      { command: ['mysql', '-uroot', '-p', 'db'] },
      { command: ['mysql', '-u', 'root', '-p'] },
      { command: ['mysql', '--password-file=/run/secrets/pw', 'db'] },
      { command: ['mysql', '-uroot', '-P', '3306', 'db'] },
      { command: ['psql', '-p', '5432', 'app'] },
      { command: ['psql', '-p5432', 'app'] },
      { command: ['tar', '-pxf', 'a.tar'] },
      { command: ['mkdir', '-p', '/srv'] },
      { command: ['cp', '-p', 'a', 'b'] },
      { command: ['ssh', '-p', '2222', 'host'] },
      { image: 'mysql:8', command: ['tar', '-pxf', 'a.tar'] },
    ];
    for (const params of ok) {
      expect(secretValueIn(params, '/params'), JSON.stringify(params)).toBeNull();
    }
  });

  it('allows a *_FILE or *_PATH variable holding a path, and still refuses a secret-named literal', async () => {
    const { secretKeyIn } = await import('./rules.js');
    const { SERVER_PARAM_SECRET_PATTERN: P } = await import('@forge/contracts/servers');
    for (const env of [
      { PASSWORD_FILE: '/run/secrets/pw' },
      { DB_PASSWORD_FILE: './secrets/pw' },
      { API_SECRET_FILE: '/run/secrets/s' },
      { TOKEN_PATH: '/run/secrets/t' },
    ]) {
      expect(secretKeyIn({ env }, P, '/params'), JSON.stringify(env)).toBeNull();
    }
    for (const env of [
      { PASSWORD_FILE: 'hunter2' },
      { PASSWORD_FILE: '../x' },
      { PASSWORD: '/run/secrets/pw' },
      { DB_PASSWORD: 'hunter2' },
      { SECRET_FILE: 4 },
    ]) {
      expect(secretKeyIn({ env }, P, '/params'), JSON.stringify(env)).not.toBeNull();
    }
  });
});
