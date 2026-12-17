// @direct-test-of packages/core/src/servers/secret-names.ts
// @direct-test-of packages/core/src/servers/credential-clients.ts
// BC-8 honest limit: no rule set can prove an arbitrary free-form command holds no secret. The
// tables in credential-rules.ts cover the clients and names they list; uncovered: a client missing
// from the table, a password fed by here-doc or pipe, one built by shell expansion or $(...), a
// literal under a name no table lists (DB_SALT), and a password in free text. A judge finding the
// next shape adds a table row and a line here, never a regex.
import { SERVER_APPROVAL_ACTIONS, serverActionsOf } from '@forge/contracts/servers';
import { describe, expect, it } from 'vitest';
import {
  deployVersionRefusal,
  otherProjectRefusal,
  reportObjectFault,
  reportTextFault,
  secretFault,
  textSecretFault,
  undeclaredRefusal,
} from './rules.js';
import rawPlants from './secret-plants.fixture.json' with { type: 'json' };

// a token-shaped plant is stored with a `{{x}}` marker inside so push protection never sees a whole token
const plants: typeof rawPlants = JSON.parse(JSON.stringify(rawPlants).replaceAll('{{x}}', ''));

describe('a command addresses only its own project\u2019s declared machines', () => {
  it('refuses a project that declared none, naming the rule (BC-2)', () => {
    expect(undeclaredRefusal('catalog', 0)?.code).toBe('SERVER_PROJECT_UNDECLARED');
    expect(undeclaredRefusal('catalog', 1)).toBeNull();
  });

  it('refuses another project\u2019s machine naming the machine and both projects (BC-3)', () => {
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

  it('judges clients by a table over the whole order: each plant is refused, each must-pass passes (ISS-1847 c8 slice 16)', async () => {
    const { secretValueIn } = await import('./rules.js');
    const bad: Record<string, unknown>[] = [
      { env: { MYSQL_OPTS: '-uroot -pSecret123' } },
      { command: ['redis-cli', '-h', 'redis', '-a', 'Secret123', 'ping'] },
      { command: 'redis-cli -h redis -a Secret123 ping' },
      { command: ['mongosh', '-u', 'root', '-p', 'Secret123', 'admin'] },
      { command: 'mongosh -u root -p Secret123 admin' },
      { command: ['docker', 'login', '-u', 'ci', '-p', 'Secret123', 'registry'] },
      { command: 'sshpass -p Secret123 ssh host' },
      { command: ['sshpass', '-pSecret123', 'ssh', 'host'] },
      { command: ['curl', '-u', 'admin:Secret123', 'https://x.internal/api'] },
      { command: 'curl -u admin:Secret123 https://x.internal/api' },
      { command: 'sudo -u app curl --user admin:Secret123 https://x.internal' },
      { command: 'sqlplus scott/Secret123@orcl' },
      { command: ['sqlplus', '-S', 'scott/Secret123@orcl'] },
      { env: { DB_PASS: 'Secret123' } },
      { env: { PASS: 'Secret123' } },
      { env: { dbPass: 'Secret123' } },
      { env: { MYSQL_PWD: 'Secret123' } },
      { command: 'DB_PASS=Secret123 run' },
      { command: 'psql postgres://app:Secret123@db/app' },
      { command: 'scp app:Secret123@host:/f .' },
      { command: 'sh -c "mysql -uroot -pSecret123 db"' },
      { command: ['sh', '-c', 'mysql -uroot -pSecret123 db'] },
      { command: 'docker exec -it db mysql -uroot -pSecret123' },
      { command: 'kubectl exec pod -- mysql -uroot -pSecret123' },
      { command: 'docker run --rm mysql:8 mysql -uroot -pSecret123' },
      { command: 'cd /srv && /usr/bin/mysql -uroot -pSecret123' },
      { command: 'openssl enc -d -in f -passin pass:Secret123' },
      { command: ['mysql'], env: { A: '-uroot -pSecret123' } },
    ];
    for (const params of bad) {
      expect(secretValueIn(params, '/params'), JSON.stringify(params)).not.toBeNull();
    }
    const ok: Record<string, unknown>[] = [
      { command: 'cp -pr /var/lib/mysql /backup/mysql' },
      { command: 'sh -c "mkdir -pv /var/lib/mysql && chown mysql:mysql /var/lib/mysql"' },
      { command: ['cp', '-pr', '/var/lib/mysql', '/backup/mysql'] },
      { image: 'mysql:8', command: ['tar', '-pxf', 'a.tar'] },
      { image: `registry.example/app@sha256:${'a'.repeat(64)}` },
      { digest: `sha256:${'b'.repeat(64)}` },
      { command: 'mysql -u root -p' },
      { command: 'mysqldump -uroot -p hub' },
      { command: 'psql -p 5432 app' },
      { command: 'psql -p5432 app' },
      { command: 'tar -pxf a.tar' },
      { command: 'mkdir -p /srv/app' },
      { command: 'cp -p a b' },
      { command: 'ssh -p 2222 host' },
      { command: 'docker run -p3306:3306 mysql:8' },
      { command: 'docker run -p 3306:3306 mysql:8' },
      { command: 'mysql --password-file=/run/secrets/pw db' },
      { command: 'docker login --password-stdin registry' },
      { command: 'docker login -u ci registry' },
      { command: 'redis-cli -h redis -p 6379 ping' },
      { command: 'curl -u admin https://x.internal' },
      { command: 'curl -u admin:$API_PW https://x.internal' },
      { command: 'curl -pf https://x.internal' },
      { command: 'mongosh --port 27017' },
      { command: 'sqlplus -S /nolog' },
      { env: { DB_PASS: '$DB_PASS_REF' } },
      { env: { PASS_FILE: '/run/secrets/pw' } },
      { env: { PASSWORD_FILE: '/run/secrets/pw' } },
      { env: { MYSQL_OPTS: '-uroot -p' } },
      { env: { MYSQL_HOST: 'db.internal' } },
      { command: 'password=$REF run' },
      { command: 'PASSWORD_FILE=/run/secrets/pw run' },
      { command: `docker pull app:v1@sha256:${'c'.repeat(64)}` },
      { env: { BYPASS: '1', PASSENGER_APP: 'x' } },
    ];
    for (const params of ok) {
      expect(secretValueIn(params, '/params'), JSON.stringify(params)).toBeNull();
    }
  });

  it('allows a *_FILE or *_PATH variable holding a path, and still refuses a secret-named literal', async () => {
    const { secretKeyIn } = await import('./rules.js');
    for (const env of [
      { PASSWORD_FILE: '/run/secrets/pw' },
      { DB_PASSWORD_FILE: './secrets/pw' },
      { API_SECRET_FILE: '/run/secrets/s' },
      { TOKEN_PATH: '/run/secrets/t' },
    ]) {
      expect(secretKeyIn({ env }, '/params'), JSON.stringify(env)).toBeNull();
    }
    for (const env of [
      { PASSWORD_FILE: 'hunter2' },
      { PASSWORD_FILE: '../x' },
      { PASSWORD: '/run/secrets/pw' },
      { DB_PASSWORD: 'hunter2' },
      { SECRET_FILE: 4 },
    ]) {
      expect(secretKeyIn({ env }, '/params'), JSON.stringify(env)).not.toBeNull();
    }
  });
});

// Every shape a judge planted against BC-8 (runs 6a26a561 and bf81a264, fake values only), replayed
// through the one function the order door calls. A `must-refuse` that is accepted is a leak; a
// `must-pass` that is refused is an affordance defect.
describe('the credential screen holds every shape a judge planted (BC-8)', () => {
  // mysql reads `-p <word>` and `--password <word>` as the database after a prompt: not a password
  const NOT_A_PASSWORD = new Set(['A01', 'A31', 'N24', 'R93']);
  const refusalOf = (params: Record<string, unknown>) => secretFault(params, 'params', true);

  it('refuses each must-refuse plant by name and lets each must-pass through', () => {
    expect(plants.length).toBeGreaterThanOrEqual(395);
    for (const p of plants) {
      if (NOT_A_PASSWORD.has(p.label.split(' ')[0] as string)) continue;
      const refusal = refusalOf(p.params);
      if (p.kind === 'must-refuse') {
        expect(refusal?.code, p.label).toBe('SERVER_COMMAND_PARAM_SECRET');
        expect(refusal?.detail, p.label).toContain('credential');
      } else {
        expect(refusal, p.label).toBeNull();
      }
    }
  });

  it('names the rule in plain grammar: an inline password flag, never a inline', () => {
    const refusal = refusalOf({ command: ['psql', '--password=Secret123', '-h', 'db'] });
    expect(refusal?.detail).toContain('holds an inline password flag');
    expect(refusal?.detail).not.toMatch(/\ba inline/);
  });

  it('reads a command word whatever its case (a refused mysql stays refused as MySQL)', () => {
    for (const command of [
      ['MySQL', '-uroot', '-pSecret123'],
      ['/usr/bin/MYSQL', '-uroot', '-pSecret123'],
    ]) {
      expect(refusalOf({ command })?.detail, command.join(' ')).toContain('glued password flag');
    }
    expect(refusalOf({ command: ['MySQL', '-u', 'root', '-p', 'hub'] })).toBeNull();
  });

  it('refuses a password piped or fed to a prompt, and passes the same command fed from a file', () => {
    const sh = (line: string) => ({ command: ['sh', '-c', line] });
    expect(
      refusalOf(sh('echo Secret123 | docker login -u ci --password-stdin r.io'))?.detail,
    ).toContain('password piped to standard input');
    expect(refusalOf(sh("echo 'Secret123' | sudo -S systemctl restart app"))?.detail).toContain(
      'password piped to standard input',
    );
    expect(refusalOf(sh('docker login --password-stdin r.io <<< Secret123'))?.detail).toContain(
      'password piped to standard input',
    );
    expect(refusalOf(sh('mysql -uroot -p hub <<EOF\nSecret123\nEOF'))?.detail).toContain(
      'password fed to a prompt',
    );
    expect(
      refusalOf(sh('cat /run/secrets/reg | docker login -u ci --password-stdin r.io')),
    ).toBeNull();
    expect(refusalOf(sh('echo ready | sudo -n systemctl restart app'))).toBeNull();
    expect(refusalOf(sh('echo "$REG_PW" | docker login -u ci --password-stdin r.io'))).toBeNull();
    expect(refusalOf(sh('kubectl apply -f - <<EOF\nkind: ConfigMap\nEOF'))).toBeNull();
  });

  it('refuses htpasswd -b, a credential header, a stripe key under a plain name, a signing key and a note', () => {
    const cases: [Record<string, unknown>, string][] = [
      [
        { command: ['htpasswd', '-b', '/etc/nginx/.htpasswd', 'admin', 'Secret123'] },
        'password argument of htpasswd',
      ],
      [{ command: ['htpasswd', '-nb', 'admin', 'Secret123'] }, 'password argument of htpasswd'],
      [
        { command: ['curl', '-H', 'X-Api-Key: abcdefghijklmnop', 'https://a.example'] },
        'credential argument of curl',
      ],
      [
        { command: ['curl', '--header', 'Cookie: sid=abc123', 'https://a.example'] },
        'credential argument of curl',
      ],
      [{ env: { STRIPE: 'sk_live_AbCdEf0123456789GhIjKl' } }, 'token prefix'],
      [{ env: { JWT_SIGNING_KEY: 'Secret123abcdef' } }, 'named like a secret'],
      [{ note: 'db password is Secret123' }, 'secret stated in prose'],
      [{ command: ['mysqladmin', '-uroot', 'password', 'NewSecret123'] }, 'glued password flag'],
    ];
    for (const [params, rule] of cases) {
      expect(refusalOf(params)?.detail, JSON.stringify(params)).toContain(rule);
    }
    for (const params of [
      { command: ['htpasswd', '-c', '/etc/nginx/.htpasswd', 'admin'] },
      { command: ['curl', '-H', 'X-Api-Key: $API_KEY', 'https://a.example'] },
      { command: ['curl', '-H', 'Authorization: Bearer $TOKEN', 'https://a.example'] },
      { command: ['curl', '-H', 'Accept: application/json', 'https://a.example'] },
      { env: { CACHE_KEY: 'user:42' } },
      { note: 'the password is required before restart' },
      { note: 'restart after the token rotation' },
    ]) {
      expect(refusalOf(params), JSON.stringify(params)).toBeNull();
    }
  });

  it('reads a name by its words, so a setting ABOUT a secret is not one', () => {
    for (const env of [
      { PASSWORD_MIN_LENGTH: '12' },
      { TOKEN_TTL_SECONDS: '3600' },
      { DB_SECRET_NAME: 'hub-db-credentials' },
      { AUTHORS: 'a,b' },
      { PASS_THROUGH: 'true' },
    ]) {
      expect(refusalOf({ env }), JSON.stringify(env)).toBeNull();
    }
    for (const env of [
      { DB_PASSWORD: 'x' },
      { API_KEY: 'x' },
      { JWT_SIGNING_KEY: 'x' },
      { clientSecret: 'x' },
      { SMTP_PASSWD: 'x' },
      { AUTH: 'x' },
    ]) {
      expect(refusalOf({ env })?.code, JSON.stringify(env)).toBe('SERVER_COMMAND_PARAM_SECRET');
    }
  });
  it('refuses a key by its shape and a password stated in Vietnamese or short English, naming the rule (ISS-1847 c8 round 4)', () => {
    const cases: [Record<string, unknown>, string][] = [
      [
        { env: { APP_KEY: 'base64:AbCdEf0123456789GhIjKlMnOpQrStUvWxYz012345=' } },
        'named like a secret',
      ],
      [{ env: { SOME_VAR: 'base64:Secret123abcdef=' } }, 'base64-encoded key'],
      [
        { command: ['sh', '-c', 'APP_KEY=base64:AbCdEf0123456789GhIjKl= php artisan serve'] },
        'base64-encoded key',
      ],
      [{ env: { APP_KEY: 'Secret123' } }, 'named like a secret'],
      [{ note: 'm\u1eadt kh\u1ea9u db l\u00e0 Secret123' }, 'secret stated in prose'],
      [{ note: 'mat khau db la Secret123' }, 'secret stated in prose'],
      [{ note: 'mk: Secret123' }, 'secret stated in prose'],
      [{ note: 'pass Secret123 for root' }, 'secret stated in prose'],
      [{ note: 'token m\u1edbi l\u00e0 abcd1234efgh5678ijkl' }, 'secret stated in prose'],
    ];
    for (const [params, rule] of cases) {
      expect(refusalOf(params)?.detail, JSON.stringify(params)).toContain(rule);
    }
  });

  it('reads a name by its words: a setting about a credential, or a reference to one, passes', () => {
    for (const env of [
      { PASSWORD_HASH_ROUNDS: '12' },
      { PASSWORD_HASH_ALGO: 'bcrypt' },
      { SECRET_STORE: 'vault' },
      { SECRET_MANAGER: 'aws' },
      { SECRETS_DIR: '/run/secrets' },
      { APP_KEY: 'secret://hub/app-key' },
      { DB_PASSWORD: '$DB_PASSWORD' },
    ]) {
      expect(refusalOf({ env }), JSON.stringify(env)).toBeNull();
    }
    for (const command of [
      ['sh', '-c', 'PASSWORD_HASH_ROUNDS=12 php artisan serve'],
      ['sh', '-c', 'SECRETS_DIR=/run/secrets php artisan serve'],
    ]) {
      expect(refusalOf({ command }), command.join(' ')).toBeNull();
    }
    for (const note of [
      'kh\u1edfi \u0111\u1ed9ng l\u1ea1i sau khi \u0111\u1ed5i m\u1eadt kh\u1ea9u',
      '\u0111\u00e3 \u0111\u1ed5i m\u1eadt kh\u1ea9u, restart \u0111\u1ec3 nh\u1eadn',
      'the pass was rotated, token expired',
      'password rotated 2024',
    ]) {
      expect(refusalOf({ note }), note).toBeNull();
    }
  });
});

// Round 5 (jd569): the note of an approve or a reject was never screened, so a text refused in the
// order's own note was kept as its decision note.
describe('a free-text field beside an order is screened by the order\u2019s own function (BC-8)', () => {
  it('refuses a credential in a decision note and a root reason, passes a plain one', () => {
    for (const note of [
      'mật khẩu db là Secret123', // i18n-allow: a Vietnamese password note is the plant
      'PGPASSWORD=Secret123 ran it',
      'mk: Secret123',
    ]) {
      expect(textSecretFault(note, '/note')?.code, note).toBe('SERVER_COMMAND_PARAM_SECRET');
      expect(textSecretFault(note, '/note')?.path).toBe('/note');
    }
    for (const note of ['checked the diff', 'not now', 'password rotation is due, restart after']) {
      expect(textSecretFault(note, '/note'), note).toBeNull();
    }
    expect(textSecretFault(undefined, '/note')).toBeNull();
  });
});

// Round 6 (j8201): a field the door stored without calling the order's screen function.
describe('a role and an agent report are screened by the same function (BC-8)', () => {
  it('refuses a credential in a machine role and in a reported result, saying what the agent does next', () => {
    for (const text of [
      'DB_PASSWORD=Secret123',
      'db root pw: Secret123',
      'root password: Secret123',
    ]) {
      expect(textSecretFault(text, '/role')?.path, text).toBe('/role');
      const report = reportTextFault(text, '/result');
      expect(report?.code, text).toBe('SERVER_COMMAND_PARAM_SECRET');
      expect(report?.detail, text).toContain('report again');
    }
    for (const text of ['mail relay', 'ran 3 steps, restarted api', 'password rotation done']) {
      expect(textSecretFault(text, '/role'), text).toBeNull();
      expect(reportTextFault(text, '/result'), text).toBeNull();
    }
  });
});

// Round 7 (j6773): the agent's reported before and after are screened by value, the false refusals narrowed.
describe('a reported before and after are screened by value, and a release label is no password (BC-8)', () => {
  it('refuses a credential inside a reported object by value and by key, naming what the agent does next', () => {
    const planted: Record<string, unknown>[] = [
      { url: 'redis://:Secret123@cache:6379' },
      { env: { DATABASE_URL: 'postgres://app:Secret123@db:5432/hub' } },
      { note: 'creds admin/Secret123' },
      { command: ['mysql', '-uroot', '-pSecret123'] },
      { log_tail: `token gh${'p_'}0123456789abcdefghijABCDEFGHIJ012345` },
      { aws: `AK${'IA'}0123456789ABCDEF` },
      { DB_PASSWORD: 'x' },
    ];
    for (const object of planted) {
      const refusal = reportObjectFault(object, 'after');
      expect(refusal?.code, JSON.stringify(object)).toBe('SERVER_COMMAND_PARAM_SECRET');
      expect(refusal?.detail).toContain('report again');
      expect(refusal?.detail).not.toContain('Secret123');
    }
    expect(
      reportObjectFault(
        { replicas: 2, image: 'app:v1.2.3', env: { IMAGE: 'app:Release2024' } },
        'before',
      ),
    ).toBeNull();
  });

  it('keeps a release label, a version path and an image tag out of the pair rule, and the pair itself in', () => {
    for (const text of ['app:Release2024', 'app:Version2', 'web:build7']) {
      expect(textSecretFault(text, '/note'), text).toBeNull();
    }
    expect(secretFault({ env: { ACCOUNT_PATH: 'billing/Version2' } }, 'params', true)).toBeNull();
    expect(textSecretFault('app:Secret123', '/note')?.code).toBe('SERVER_COMMAND_PARAM_SECRET');
    expect(secretFault({ env: { ACCOUNT: 'admin/Secret123' } }, 'params', true)?.detail).toContain(
      'a user and password pair',
    );
  });

  it('says a report with no signature in its route is simply reported again, with no lease it does not have', () => {
    const drop = reportTextFault(
      'DB_PASSWORD=Secret123',
      '/result',
      'The credential stays on the host until the drop is confirmed',
    );
    expect(drop?.detail).not.toContain('same signature');
    expect(drop?.detail).not.toContain('minutes');
  });
});
