// @direct-test-of packages/core/src/servers/order-shapes.ts
// @direct-test-of packages/core/src/servers/screen-text.ts
// ISS-1889: the order door decides by the shape each (kind, action) allows. Every rule below has a
// case that goes red without it, and every seeded shape has its own test.
import { describe, expect, it } from 'vitest';
import {
  CLIENT_ROWS,
  ENV_VALUE_TYPES,
  envValueType,
  isHostname,
  isImageRef,
  isPlainUrl,
  lineShapeFault,
  NOTE_MAX,
  orderParamsFault,
  proseFault,
} from './order-shapes.js';
import { screenText } from './screen-text.js';

const k8s = (action: string, params: Record<string, unknown>) =>
  orderParamsFault('k8s', action, params);
const W = 'deployment/api';

describe('structured actions take no free text (criterion 1)', () => {
  it('passes restart, scale, deploy and rollback with exactly their typed fields', () => {
    expect(k8s('restart', { target: W })).toBeNull();
    expect(k8s('scale', { target: W, replicas: 3 })).toBeNull();
    expect(k8s('deploy', { target: W, image: 'registry.sidcorp.co/hub/api:1.2.3' })).toBeNull();
    expect(k8s('rollback', { target: W })).toBeNull();
    expect(orderParamsFault('docker', 'deploy', { target: 'app', version: 'v1.4.2' })).toBeNull();
    expect(
      orderParamsFault('docker', 'deploy', { target: 'app', version: '2024-12-01.3' }),
    ).toBeNull();
    for (const bad of ['latest', 'a b', '.x', 'a'.repeat(129), 'pw=hunter2']) {
      expect(
        orderParamsFault('docker', 'deploy', { target: 'app', version: bad }),
        bad,
      ).not.toBeNull();
    }
    expect(orderParamsFault('host', 'restart', { target: 'systemd:nginx' })).toBeNull();
  });

  it('refuses a free-text field on every structured action, naming kind, action, field and the legal shape', () => {
    const own: Record<string, Record<string, unknown>> = {
      restart: {},
      scale: { replicas: 1 },
      rollback: {},
      deploy: { image: 'a:1' },
      delete_pod: {},
    };
    for (const action of Object.keys(own)) {
      const refusal = k8s(action, { target: W, ...own[action], note: 'check it' });
      expect(refusal?.code, action).toBe('SERVER_COMMAND_PARAM_SHAPE');
      expect(refusal?.detail, action).toContain(`k8s ${action}`);
      expect(refusal?.detail, action).toContain('note');
      expect(refusal?.detail, action).toContain('takes no free text');
      expect(refusal?.path).toBe('/params/note');
    }
  });

  it('refuses an unknown field whose name hides an invisible character, and shows no part of it', () => {
    for (const key of ['no​te', 'note⁠', 'n­ote', 'note️', 'noteㅤ']) {
      const refusal = k8s('restart', { target: W, [key]: 'because' });
      expect(refusal?.code, JSON.stringify(key)).toBe('SERVER_COMMAND_PARAM_SHAPE');
      expect(refusal?.path).toBe('/params/<key #1>');
      expect(JSON.stringify(refusal)).not.toContain('because');
    }
  });

  it('refuses a missing required field, a mistyped one and an action the kind does not take', () => {
    expect(k8s('scale', { target: W })?.detail).toContain('replicas is required');
    expect(k8s('scale', { target: W, replicas: 99 })?.detail).toContain('replicas');
    expect(k8s('restart', { target: 'api' })?.detail).toContain(
      '<deployment|statefulset|daemonset>/',
    );
    expect(orderParamsFault('host', 'set_command', { target: 'nginx' })?.detail).toContain(
      'host set_command takes no params',
    );
  });
});

describe('every shape approved in the field keeps working (ISS-1889 guard)', () => {
  // the succeeded orders of the forge project's machines on forge-dev (GET servers/commands, 2026-12-19): one case per shape
  const FIELD: [string, 'k8s' | 'docker', string, Record<string, unknown>][] = [
    ['status', 'k8s', 'status', { target: 'deployment/catalog-lsm-worker-labeling' }],
    ['logs', 'k8s', 'logs', { target: 'deployment/hub-lsm-frontend' }],
    ['logs with tail', 'k8s', 'logs', { tail: 3, target: 'deployment/hub-cnw-api' }],
    ['events', 'k8s', 'events', { target: 'deployment/hub-cnw-api' }],
    ['backup_db', 'docker', 'backup_db', { db: 'postgres', target: 'forge-infra-proof-pg' }],
    ['restart', 'docker', 'restart', { target: 'forge-infra-proof' }],
  ];
  it.each(FIELD)('%s', (_label, kind, action, params) => {
    expect(orderParamsFault(kind, action, params)).toBeNull();
  });

  it('catalog-api c12 set_command 2521895f is still orderable (the full argv is in the seeded test below)', () => {
    expect(
      k8s('set_command', {
        target: 'deployment/catalog-lsm-worker-labeling',
        container: 'worker',
        command: ['php', 'artisan', 'queue:work', '--queue=a,b', '--tries=3', '--name=default'],
      }),
    ).toBeNull();
  });
});

describe('a set_env value is typed, anything else is an unknown shape (criterion 2)', () => {
  const env = (value: string, key = 'APP_SETTING') =>
    k8s('set_env', { target: W, env: { [key]: value } });

  // one case per type, so a type removed from the registry goes red here
  const LEGAL: Record<string, string> = {
    number: '3600',
    boolean: 'true',
    enum: 'debug',
    duration: '15m',
    semver: 'v1.4.2',
    url: 'https://sso.sidcorp.co/oauth/token',
    path: '/run/secrets/db',
    hostname: 'db.internal',
    'ip-list': '185.100.87.0/24,47.77.203.255',
    image:
      'registry.sidcorp.co/hub/api:1.2.3@sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
    digest: 'sha256:9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
    secret: 'secret://hub-db-credentials',
  };

  it('has a test for every registered type, and each legal value is of its own type', () => {
    expect(Object.keys(LEGAL).sort()).toEqual(ENV_VALUE_TYPES.map((t) => t.name).sort());
    for (const [type, value] of Object.entries(LEGAL)) {
      expect(env(value, type === 'path' ? 'APP_CONFIG_FILE' : 'APP_SETTING'), type).toBeNull();
      expect(ENV_VALUE_TYPES.find((t) => t.name === type)?.test(value), type).toBe(true);
    }
  });

  it('refuses an unclassified value as an unknown shape naming the legal types, never echoing it', () => {
    for (const value of [
      'Zq7fakePw41',
      'host=db user=app password=Secret123',
      'PASSWORD=Secret123',
      '{"password":"Secret123"}',
      '-uroot -pSecret123',
      'admin:Secret123',
      'admin/Secret123',
      '$DB_PASSWORD',
      'AKIAIOSFODNN7EXAMPLE',
      '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
    ]) {
      const refusal = env(value, 'DB_SETTING');
      expect(refusal?.code, value).toBe('SERVER_COMMAND_PARAM_SHAPE');
      expect(refusal?.detail, value).toContain('unknown shape');
      for (const type of ENV_VALUE_TYPES) expect(refusal?.detail).toContain(type.name);
      expect(refusal?.detail).toContain('k8s set_env');
      expect(refusal?.path).toBe('/params/env/DB_SETTING');
      expect(JSON.stringify(refusal)).not.toContain(value);
    }
  });

  it('refuses a URL with userinfo, an empty user, a query secret and a scheme outside the list', () => {
    for (const url of [
      'postgres://app:Secret123@db.internal:5432/hub',
      'redis://:Secret123@cache:6379/0',
      'https://user:Secret123@api.example.com/v1',
      'https://token@api.example.com/v1',
      'jdbc:mysql://db:3306/hub?user=root&password=Secret123',
      'https://api.example.com/v1?api_key=Zq7fakePw41',
      'https://hooks.example.com/#Zq7fakePw41',
    ]) {
      expect(isPlainUrl(url), url).toBe(false);
      expect(env(url)?.code, url).toBe('SERVER_COMMAND_PARAM_SHAPE');
    }
    expect(isPlainUrl('postgres://db.internal:5432/hub?sslmode=require')).toBe(true);
    expect(isPlainUrl('postgres://app@db.internal:5432/hub')).toBe(false);
  });

  it('refuses a lone word as a hostname and an untagged or password-tagged image', () => {
    expect(isHostname('hunter2')).toBe(false);
    expect(isHostname('db:5432')).toBe(true);
    expect(isHostname('10.0.0.5')).toBe(true);
    for (const v of [
      'admin:Secret123',
      'admin/Secret123',
      'user:Secret123@registry.io/app',
      'app',
    ]) {
      expect(isImageRef(v), v).toBe(false);
    }
    expect(isImageRef('redis:7-alpine')).toBe(true);
    expect(isImageRef('app:3f9a2c1')).toBe(true);
  });

  it('takes a path only under a name that says it holds a path, and a hostname only lower-case and dotted', () => {
    expect(env('/run/x', 'PASSWORD')?.code).toBe('SERVER_COMMAND_PARAM_SHAPE');
    expect(env('/run/x', 'DB_PASSWORD_FILE')).toBeNull();
    expect(env('/app', 'PWD')).toBeNull();
    expect(env('/srv/app', 'WORKDIR')).toBeNull();
    expect(isHostname('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJqdWRnZSJ9.c2lnbmF0dXJl')).toBe(false);
    expect(isHostname('SG.AbCdEf0123456789.MnOpQrStUv')).toBe(false);
  });

  it('refuses a bad name, an oversize or non-string value, and a name both set and unset', () => {
    expect(k8s('set_env', { target: W, env: { 'DB PASS': '1' } })?.detail).toContain('an env name');
    expect(k8s('set_env', { target: W, env: { A: 'x'.repeat(401) } })?.code).toBe(
      'SERVER_COMMAND_PARAM_SHAPE',
    );
    expect(k8s('set_env', { target: W, env: { A: 5 } })?.code).toBe('SERVER_COMMAND_PARAM_SHAPE');
    expect(k8s('set_env', { target: W, env: { A: '1' }, unset: ['A'] })?.detail).toContain(
      'not both',
    );
    expect(k8s('set_env', { target: W, unset: ['OLD_FLAG'] })).toBeNull();
  });

  it('shows a plain env name in the path and a placeholder for a name that is text', () => {
    expect(env('Zq7fakePw41', 'LOG_FORMAT')?.path).toBe('/params/env/LOG_FORMAT');
    const token = `GHP_${'0123456789ABCDEF'.repeat(2)}`;
    expect(k8s('set_env', { target: W, env: { [token]: 'x' } })?.path).toBe('/params/env/<key #0>');
  });

  it('seeded: a value approved in the field keeps working (the plain shapes of the replay fixture)', () => {
    for (const [key, value] of [
      ['PASSWORD_MIN_LENGTH', '12'],
      ['TOKEN_TTL_SECONDS', '3600'],
      ['LOG_LEVEL', 'debug'],
      ['AUTH_ENABLED', 'true'],
      ['JWT_ISSUER', 'hub.sidcorp.co'],
      ['TOKEN_EXPIRY', '1h'],
      ['IMAGE', 'redis:7-alpine'],
      ['DB_URL_NOPW', 'postgres://db.internal:5432/hub?sslmode=require'],
      ['SECRETS_DIR', '/run/secrets'],
      ['PW_FILE', '/run/secrets/db'],
    ] as const) {
      expect(envValueType(value), `${key}=${value}`).not.toBeNull();
      expect(k8s('set_env', { target: W, env: { [key]: value } }), key).toBeNull();
    }
  });
});

describe('a note is a reason, not a value (criterion 2)', () => {
  it('passes prose of any language and a label, and nothing when absent', () => {
    for (const note of [
      'checked the diff, approved',
      'restart after the password rotation',
      'khởi động lại sau khi đổi mật khẩu', // i18n-allow: a Vietnamese reason is the case
      'das Passwort wurde rotiert, bitte neu starten',
      'approved for REQ-126 on 2026-12-18',
      '重启之后再检查',
    ]) {
      expect(proseFault(note, '/note'), note).toBeNull();
    }
    expect(proseFault(undefined, '/note')).toBeNull();
  });

  it('refuses a value shape with "write a reason, not a value", keeping the field name and the limit', () => {
    for (const note of [
      'db password is Secret123',
      'mật khẩu db là Secret123', // i18n-allow: a Vietnamese password note is the plant
      'PGPASSWORD=Secret123 ran it',
      'mk: Secret123',
      'Zq7fakePw41',
      'run mysql -uroot -pSecret123 first',
      'https://user:Secret123@host/x',
      'see postgres://app@db/x',
      'ghp_0123456789abcdefghijABCDEFGHIJ012345',
      'admin/Secret123 for the db',
    ]) {
      const refusal = proseFault(note, '/note');
      expect(refusal?.code, note).toBe('SERVER_COMMAND_PARAM_SHAPE');
      expect(refusal?.detail, note).toContain('write a reason, not a value');
      expect(refusal?.path).toBe('/note');
      expect(JSON.stringify(refusal)).not.toContain('Secret123');
    }
  });

  it(`refuses a note over ${NOTE_MAX} characters and a note with an invisible character`, () => {
    expect(proseFault(`ok ${'word '.repeat(60)}`, '/note')?.detail).toContain(`${NOTE_MAX}`);
    expect(proseFault('restart​ after', '/note')?.code).toBe('SERVER_COMMAND_PARAM_SHAPE');
  });
});

describe('screenText strips every default-ignorable code point, for keys and notes', () => {
  it('reads a key or a note as what it spells', () => {
    expect(screenText('DB_PASS​WORD')).toBe('DB_PASSWORD');
    expect(screenText('noㅤte️')).toBe('note');
    expect(screenText('a⁠b­c')).toBe('abc');
  });
});

describe('set_command and exec argv match a per-client flag allowlist (criterion 3)', () => {
  const cmd = (command: unknown) => k8s('set_command', { target: W, command });
  const exec = (command: unknown) => k8s('exec', { target: W, command });

  it('seeded: catalog-api c12 set_command 2521895f (php artisan queue:work and its flags) keeps working', () => {
    const queues =
      'dispatch-custom-label-catalog,sync-custom-label-catalog-design,calc-request-labeling,custom-label-catalog,custom-label-all-catalog,custom-label-catalog-design,custom-label-all-catalog-design,design-niche-catalog,design-niche-all-catalog,design-niche-catalog-design,design-niche-all-catalog-design,re-index-catalog-changes,dispatch-catalog-report-calculation,calc-catalog-design,index-catalog-site-mapping-histories';
    const c12 = {
      target: 'deployment/catalog-lsm-worker-labeling',
      command: [
        'php',
        'artisan',
        'queue:work',
        `--queue=${queues}`,
        '--tries=3',
        '--timeout=600',
        '--memory=256',
        '--sleep=3',
        '--max-jobs=500',
        '--max-time=3600',
        '--name=default',
      ],
      container: 'worker',
    };
    expect(k8s('set_command', c12)).toBeNull();
  });

  const DRY = ['node', 'dist/scripts/phone-canonical-dry-run.js'];
  const APPLY = ['node', 'dist/scripts/phone-canonical-apply.js'];
  const BOT = '/usr/local/bin/gwork-inventory-bot';
  const UUID = '0b8f3c1e-5d2a-4c6e-9a47-1f2e3d4c5b6a';

  it('refuses by name a malformed value, an unknown option, an extra positional and an injection on the phone and gwork rows', () => {
    const bad: string[][] = [
      [...DRY, '--out', 'relative.json'],
      [...DRY, '--out', '/tmp/../etc/x'],
      [...DRY, '--tenant', 'a;b'],
      [...DRY, '--country', '$(x)'],
      [...DRY, '--tenant', '`x`'],
      [...DRY, '--tenant', 'a\nb'],
      [...DRY, '--bogus'],
      [...DRY, 'extra'],
      [...APPLY, '--digest', 'zz'],
      [...APPLY, '--digest', 'abcdef12; rm -x'],
      [...APPLY, '--approved-counts', 'a=b'],
      [...APPLY, '--confirm=yes'],
      [...APPLY, '--force'],
      [...APPLY, 'extra'],
      [BOT, 'allowlist-add', '--group', 'plain', '--name', 'n', '--by', 'u'],
      [BOT, 'allowlist-add', '--group', 'feed:a', '--name', 'x; rm -x', '--by', 'u'],
      [BOT, 'allowlist-add', '--group', 'feed:a', '--name', '$(x)', '--by', 'u'],
      [BOT, 'allowlist-add', '--group', 'feed:a', '--name', '`x`', '--by', 'u'],
      [BOT, 'allowlist-add', '--group', 'feed:a', '--name', 'a\nb', '--by', 'u'],
      [BOT, 'allowlist-add', '--group', 'feed:a', '--name', 'n', '--by', 'u', '--x'],
      [BOT, 'group-link', '--group', 'feed:a', '--building', 'not-a-uuid', '--by', 'u'],
      [BOT, 'group-link', '--group', 'feed:a', '--building', UUID, '--by', 'u', 'extra'],
      [BOT, 'version', 'extra'],
      [BOT, 'reprocess-no-name', '--dry-run=1'],
      [BOT, 'delete-all'],
      ['/usr/local/bin/other', 'version'],
    ];
    for (const argv of bad) {
      for (const run of [cmd, exec]) {
        const r = run(argv);
        expect(r?.code, argv.join(' ')).toBe('SERVER_COMMAND_PARAM_SHAPE');
      }
    }
    expect(exec([BOT, 'delete-all'])?.detail).toContain('subcommand is not listed');
    expect(exec([...DRY, '--tenant', 'a;b'])?.detail).toContain('--tenant');
  });

  // one passing argv per seeded client row, so a row deleted from CLIENT_ROWS goes red here
  const SEEDED: Record<string, string[]> = {
    'php artisan queue:work': ['php', 'artisan', 'queue:work', '--queue=emails', '--tries=3'],
    'php artisan queue:restart': ['php', 'artisan', 'queue:restart'],
    'php artisan schedule:run': ['php', 'artisan', 'schedule:run'],
    'php artisan cache:clear': ['php', 'artisan', 'cache:clear'],
    'php artisan config:clear': ['php', 'artisan', 'config:clear'],
    'php artisan migrate:status': ['php', 'artisan', 'migrate:status'],
    'php artisan migrate': ['php', 'artisan', 'migrate', '--force'],
    node: ['node', 'dist/worker.js', '--queue=emails', '--concurrency=4'],
    'node dist/scripts/phone-canonical-dry-run.js': [...DRY, '--recount', '--out', '/tmp/o.json', '--tenant', 'sid-growth', '--country=VN'],
    'node dist/scripts/phone-canonical-apply.js': [...APPLY, '--confirm', '--digest', 'sha256:' + 'a'.repeat(64), '--undo-file=/tmp/u.json', '--undo', '--approved-counts', 'total=120,changed=7', '--tenant', 'sid-growth', '--country', 'VN'],
    [`${BOT} version`]: [BOT, 'version'],
    [`${BOT} allowlist-add`]: [BOT, 'allowlist-add', '--group', 'feed:abc_12', '--name', 'Nguy\u1ec5n Van A (kho 2)', '--by', 'tung'],
    [`${BOT} group-link`]: [BOT, 'group-link', '--group=feed:abc_12', '--building', UUID, '--by', 'tung'],
    [`${BOT} reprocess-no-name`]: [BOT, 'reprocess-no-name', '--dry-run'],
    'redis-cli': ['redis-cli', '-h', 'redis', 'ping'],
    psql: ['psql', '-p5432', '-h', 'db', '-U', 'app', '-d', 'hub'],
    tail: ['tail', '-n', '200', '/var/log/mysql/error.log'],
    ls: ['ls', '-la', '/var/lib/mysql'],
    mkdir: ['mkdir', '-pv', '/var/lib/mysql'],
    'kubectl get': ['kubectl', 'get', 'pods', '-n', 'hub', '-o', 'wide'],
    'kubectl describe': ['kubectl', 'describe', 'deployment/hub', '-n', 'hub'],
    'kubectl logs': ['kubectl', 'logs', 'deployment/hub', '--tail', '50', '--since=30m'],
    'kubectl top': ['kubectl', 'top', 'pods'],
    'kubectl rollout status': ['kubectl', 'rollout', 'status', 'deployment/hub'],
  };

  it('has a passing case for every client row and every row is covered', () => {
    expect(Object.keys(SEEDED).sort()).toEqual(
      CLIENT_ROWS.map((r) => r.words.join(' '))
        .sort()
        .filter((v, i, a) => a.indexOf(v) === i),
    );
    for (const [row, argv] of Object.entries(SEEDED)) {
      expect(cmd(argv), row).toBeNull();
      expect(exec(argv), row).toBeNull();
    }
  });

  it('admits php artisan migrate --force and still refuses every wider migrate shape by name', () => {
    expect(exec(['php', 'artisan', 'migrate', '--force'])).toBeNull();
    expect(cmd(['php', 'artisan', 'migrate', '--force'])).toBeNull();
    expect(exec(['php', 'artisan', 'migrate', '--seed', '--force'])?.detail).toContain('--seed');
    expect(exec(['php', 'artisan', 'migrate', '--path=/tmp/x', '--force'])?.detail).toContain(
      '--path',
    );
    for (const word of [
      'migrate:fresh',
      'migrate:reset',
      'migrate:refresh',
      'migrate:rollback',
      'db:wipe',
      'db:seed',
    ]) {
      expect(exec(['php', 'artisan', word, '--force'])?.detail, word).toContain(
        'subcommand is not listed',
      );
    }
  });

  it('refuses an unlisted client, naming the human-read route, and repeats none of the words', () => {
    for (const argv of [
      ['mysql', '-uroot', '-pSecret123', 'db'],
      ['sh', '-c', 'PGPASSWORD=Secret123 pg_dump app'],
      ['env', 'PASSWORD=Secret123', 'node', 'server.js'],
      ['/usr/bin/mysql', '-uroot'],
      ['curl', '-u', 'admin:Secret123', 'https://api.example.com'],
      ['sudo', 'systemctl', 'restart', 'app'],
    ]) {
      const refusal = cmd(argv);
      expect(refusal?.code, argv[0]).toBe('SERVER_COMMAND_PARAM_SHAPE');
      expect(refusal?.detail).toContain('k8s set_command');
      expect(refusal?.detail).toContain('exec');
      expect(refusal?.detail).toContain('approves');
      expect(refusal?.path).toBe('/params/command');
      expect(JSON.stringify(refusal)).not.toContain('Secret123');
      expect(k8s('exec', { target: W, command: argv })?.detail).toContain('root_session');
    }
  });

  it('refuses an unlisted flag, an unlisted subcommand, a mistyped value and a stray argument', () => {
    expect(cmd(['node', 'server.js', '--password=Secret123'])?.detail).toContain(
      'is not listed for node',
    );
    expect(cmd(['php', 'artisan', 'tinker'])?.detail).toContain('subcommand is not listed');
    expect(cmd(['php', 'artisan', 'queue:work', '--tries=lots'])?.detail).toContain('whole number');
    expect(cmd(['node', 'server.js', 'Zq7fakePw41'])?.detail).toContain('takes no argument');
    expect(cmd(['psql', '-pSecret123'])?.detail).toContain('is not listed');
    expect(cmd(['psql', '-h', 'db', '-c', 'select 1'])?.detail).toContain('-c');
    expect(cmd(['redis-cli', '-a', 'Secret123', 'ping'])?.detail).toContain('is not listed');
    expect(cmd(['node', 'Zq7fakePw41'])?.detail).toContain('script');
    const none = cmd(['node', '--password', 'Secret123']);
    expect(JSON.stringify(none)).not.toContain('Secret123');
  });

  it('refuses a malformed argv and a flag long enough to be text', () => {
    expect(cmd('node server.js')?.detail).toContain('is a list');
    expect(cmd([])?.code).toBe('SERVER_COMMAND_PARAM_SHAPE');
    expect(cmd(['node', 'a.js', `--${'x'.repeat(30)}`])?.detail).toContain('<flag>');
  });

  it('holds a typed session line to the same rows', () => {
    expect(lineShapeFault({ kind: 'kubectl', argv: ['get', 'pods', '-n', 'hub'] })).toBeNull();
    expect(lineShapeFault({ kind: 'kubectl', argv: ['kubectl', 'get', 'pods'] })).toBeNull();
    expect(lineShapeFault({ kind: 'exec', command: ['ls'] })).toBeNull();
    const refused = lineShapeFault({
      kind: 'kubectl',
      argv: ['set', 'env', 'deploy/hub', 'DB_PASSWORD=Secret123'],
    });
    expect(refused?.code).toBe('SERVER_COMMAND_PARAM_SHAPE');
    expect(JSON.stringify(refused)).not.toContain('Secret123');
    expect(lineShapeFault({ kind: 'exec', command: ['mysql', '-pSecret123'] })?.path).toBe(
      '/line/command',
    );
  });
});

describe('a secret-named variable takes a secret reference only (ISS-1959)', () => {
  const setEnv = (env: Record<string, string>) => k8s('set_env', { target: W, env });

  it('refuses a typed value under a secret-named key, naming kind, action, field and the legal shape', () => {
    for (const key of [
      'DB_PASSWORD',
      'API_TOKEN',
      'STRIPE_KEY',
      'SECRET_KEY_BASE',
      'SESSION_SECRET_VALUE',
    ]) {
      for (const value of ['98127312', 'hunter2', 'true']) {
        const refusal = setEnv({ [key]: value });
        expect(refusal?.code, `${key}=${value}`).toBe('SERVER_COMMAND_PARAM_SHAPE');
        expect(refusal?.path).toBe(`/params/env/${key}`);
        expect(refusal?.detail).toContain('k8s set_env');
        expect(refusal?.detail).toContain('secret://<name>');
        expect(JSON.stringify(refusal)).not.toContain(value);
      }
    }
  });

  it('still takes secret:// under a secret-named key and typed values under ordinary keys', () => {
    expect(setEnv({ DB_PASSWORD: 'secret://hub-db-pw', API_TOKEN: 'secret://api' })).toBeNull();
    expect(setEnv({ WORKERS: '4', LOG_LEVEL: 'debug', PUBLIC_KEY_ID: '12' })).toBeNull();
    expect(
      orderParamsFault('docker', 'set_env', { target: 'web', env: { PORT: '8080' } }),
    ).toBeNull();
  });

  it('passes the settings and locators of a credential, whole name read (ISS-1960)', () => {
    const legal: [string, string][] = [
      ['PASSWORD_MIN_LENGTH', '12'],
      ['TOKEN_TTL_SECONDS', '3600'],
      ['PWD', '/srv/app'],
      ['DB_URL_NOPW', 'postgres://db.internal:5432/hub'],
      ['PASSWORD_FILE', '/run/secrets/pw'],
    ];
    for (const [key, value] of legal) expect(setEnv({ [key]: value }), key).toBeNull();
  });
});

describe('a deploy by script and a named read (ISS-1960)', () => {
  it('passes a script deploy and a named read, and refuses the shapes that are neither', () => {
    expect(
      orderParamsFault('docker', 'deploy', { script: 'epod-deploy', version: 'v1.4.2' }),
    ).toBeNull();
    expect(orderParamsFault('host', 'deploy', { script: 'epod-deploy' })).toBeNull();
    expect(orderParamsFault('docker', 'read', { name: 'migrate-status' })).toBeNull();
    expect(orderParamsFault('host', 'read', { name: 'app-env' })).toBeNull();
    // both a target and a script, neither, a host with a target, a free-text field, a read on a k8s machine
    expect(orderParamsFault('docker', 'deploy', { script: 'a', target: 'b' })?.detail).toContain(
      'not both',
    );
    expect(orderParamsFault('docker', 'deploy', {})?.detail).toContain('name what to deploy');
    expect(orderParamsFault('host', 'deploy', { target: 'nginx' })).not.toBeNull();
    expect(orderParamsFault('docker', 'read', { name: 'x', command: ['sh'] })).not.toBeNull();
    expect(orderParamsFault('docker', 'read', { name: 'a b' })).not.toBeNull();
    expect(orderParamsFault('docker', 'read', {})).not.toBeNull();
    expect(orderParamsFault('k8s', 'read', { name: 'x' })?.detail).toContain('takes no params');
  });
});
