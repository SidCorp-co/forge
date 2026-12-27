// @direct-test-of packages/core/src/servers/report-shapes.ts
// @direct-test-of packages/core/src/servers/masking.ts
// @direct-test-of packages/core/src/servers/output-mask.ts
// ISS-1847 BC-8, round 12: what a machine reports back is kept only in typed shapes and WITHHELD
// otherwise (a report is never refused); the same read-time rule serves rows stored raw before it.
// Every value below is fake. The plants are the judge's (r12-c8-secret-plants-b1b19c5f).
import { describe, expect, it } from 'vitest';
import { maskedByOrderRules, maskedObject } from './masking.js';
import { orderParamsFault } from './order-shapes.js';
import {
  isSecretNamed,
  withheldFailure,
  withheldMark,
  withheldObject,
  withheldText,
} from './report-shapes.js';
import { screenText } from './screen-text.js';

const V = 'Fk12Secret987';
const ctx = { kind: 'k8s', action: 'set_env', field: 'after' };
const cgj = '͏';
const polish = 'hasło Secret123'; // i18n-allow: a Polish plant of the judge's

describe('a k8s exec result is read as a log: its ordinary lines are shown', () => {
  it('shows the output of a migrate and masks only a line that looks like a credential', () => {
    const out =
      '  INFO  Running migrations.\n  2026_12_20_000001_create_blocked_users_table ........ 12ms DONE';
    expect(withheldText(out, { kind: 'k8s', action: 'exec', field: 'result' })).toBe(out);
    const shown = withheldText(`DB_PASSWORD=${V}`, {
      kind: 'k8s',
      action: 'exec',
      field: 'result',
    });
    expect(shown).not.toContain(V);
  });
});

describe('a reported object keeps typed shapes and withholds the rest', () => {
  it.each([
    ['k8s DB_PASSWORD', { DB_PASSWORD: V }],
    ['docker DB_PASSWORD, a number', { DB_PASSWORD: '98127312' }],
    ['API_TOKEN', { API_TOKEN: `tok${V}` }],
    ['an invisible character in the key', { [`DB_PASS${cgj}WORD`]: V }],
    ['a nested secret-named key', { env: { SESSION_SECRET: V } }],
    ['a key holding a password in JSON', { service: { PW: V } }],
    ['a plain key with a free-text value', { note: `the DB password is ${V}` }],
    ['a value that is a secret itself, as a key', { [V]: 'x' }],
  ])('%s', (_n, object) => {
    const out = withheldObject(object, ctx);
    expect(JSON.stringify(out)).not.toContain(V);
    expect(JSON.stringify(out)).not.toContain('98127312');
    expect(JSON.stringify(out)).not.toContain(`tok${V}`);
    expect(JSON.stringify(out)).toContain('[withheld: k8s set_env after');
  });

  it('names (kind, action), the field and the reason, and never the value', () => {
    expect(withheldObject({ DB_PASSWORD: V }, ctx)).toEqual({
      DB_PASSWORD: '[withheld: k8s set_env after, secret-named field]',
    });
    expect(withheldObject({ note: `pw ${V}` }, ctx)).toEqual({
      note: '[withheld: k8s set_env after, unknown shape]',
    });
  });

  it('keeps legal values readable, a secret:// reference under a secret-named key included', () => {
    const legal = {
      replicas: 3,
      ready: true,
      image: 'ghcr.io/acme/api:v1.2.3',
      digest: `sha256:${'a'.repeat(64)}`,
      sha256: 'a'.repeat(64),
      version: '1.4.2',
      at: '2026-12-19T10:00:00Z',
      host: 'db.internal.example.com',
      DB_PASSWORD: 'secret://db-password',
      exitCode: 0,
      note: 'restarted after the rotation, approved by ops',
      public:
        'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOZk0yZBOmdzzmPDVsqYDDabcdefghijklmnopqrstu me@host',
    };
    expect(withheldObject(legal, ctx)).toEqual(legal);
  });

  it('is idempotent, so a row served after it was stored is unchanged', () => {
    const once = withheldObject({ DB_PASSWORD: V, note: V, replicas: 2 }, ctx);
    expect(withheldObject(once, ctx)).toEqual(once);
  });
});

describe('a Coolify status reads whole, a value in its place does not (ISS-2044)', () => {
  const read = (status: string) =>
    withheldObject({ status }, { kind: 'coolify', action: 'restart', field: 'before' }).status;
  it.each([
    'running:healthy',
    'exited:unhealthy',
    'degraded:unhealthy',
    'running:unknown:excluded',
  ])('%s', (status) => expect(read(status)).toBe(status));
  it.each(['running:hunter2', 'admin:healthy', 'running:healthy:s3cretX9'])(
    'withholds %s',
    (status) => expect(read(status)).toBe('[withheld: coolify restart before, unknown shape]'),
  );
});

describe('a deployed image tag reads whole (ISS-1943)', () => {
  const params = { kind: 'docker', action: 'deploy', field: 'params' };
  it.each(['148.0.7778.97', '2024-12-01.3', 'release_7', '1.2', 'v1.2.3', 'Build_A.7-rc1'])(
    'tag %s is shown to the approver and the history',
    (version) => {
      expect(maskedObject({ target: 'app', version }, params)).toEqual({ target: 'app', version });
      expect(withheldObject({ version }, { ...params, field: 'after' })).toEqual({ version });
    },
  );

  it.each([
    ['a 129-character tag', 'a'.repeat(129)],
    ['a spaced one', 'v1 2'],
    ['latest', 'latest'],
    ['a leading dot', '.hidden'],
  ])('%s is refused at the door, so no new rule shows it', (_n, version) => {
    expect(orderParamsFault('docker', 'deploy', { target: 'app', version })).not.toBeNull();
  });

  it.each([
    ['a 129-character tag', 'A1'.repeat(65)],
    ['a credential', 'ghp_aB3dE5gH7jK9mN1pQ3sT5vX7zA9cE1gI3kM5'],
  ])('%s is withheld on read', (_n, version) => {
    expect(maskedObject({ version }, params)).toEqual({
      version: expect.stringContaining('[withheld:'),
    });
  });

  it('a tag under another key, or a secret-named one, is still typed-only', () => {
    expect(maskedObject({ note: 'Zq9.Xy_77' }, params)).toEqual({
      note: expect.stringContaining('[withheld:'),
    });
    expect(maskedObject({ DB_PASSWORD_VERSION: 'Zq9.Xy_77' }, params)).toEqual({
      DB_PASSWORD_VERSION: expect.stringContaining('[withheld:'),
    });
  });
});

describe('a reported text keeps typed lines and withholds the rest', () => {
  it.each([
    'set; the DB password is now Fk12Secret987',
    'restarted; DB password is Fk12Secret987',
    'new pw Fk12Secret987 applied',
    'mật khẩu db là Fk12Secret987', // i18n-allow: a Vietnamese plant of the judge's
    "mysql -uroot -pFk12Secret987 -e 'select 1'",
    'mysql -uroot -pFk12Secret987',
    'yes Fk12Secret987 | passwd app',
    'sshpass -p Fk12Secret987 ssh h',
    'issued; temp password Fk12Secret987',
    '{"DB_PASSWORD":"Fk12Secret987"}',
    `DB_PASS${cgj}WORD=Fk12Secret987`,
  ])('withholds %s', (text) => {
    const out = withheldText(text, { kind: 'k8s', action: 'set_env', field: 'result' });
    expect(out).not.toContain(V);
    expect(out).toBe('[withheld: k8s set_env result, unknown shape]');
  });

  it('keeps legal reports readable and one placeholder per run of withheld lines', () => {
    for (const text of [
      'exit 0',
      'deployment/api: 1/1 ready, 0 restarts',
      '3 workers reloaded in 1.2s',
      `sha256:${'b'.repeat(64)}`,
      'secret://db-password',
      'NAME READY STATUS RESTARTS AGE\nhub-7d9f8b6c5-x2k4j 1/1 Running 0 3d',
      'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOZk0yZBOmdzzmPDVsqYDDabcdefghijklmnopqrstu',
      'restart after the password rotation, approved by ops',
    ]) {
      expect(withheldText(text, ctx), text).toBe(text);
    }
    expect(withheldText(`ok\n${V}\nx ${V}\ndone`, ctx)).toBe(
      'ok\n[withheld: k8s set_env after, unknown shape]\ndone',
    );
  });

  it('keeps a certificate line and drops only an untyped comment', () => {
    const cert =
      'ssh-ed25519-cert-v01@openssh.com AAAAIHNzaC1lZDI1NTE5LWNlcnQtdjAxQG9wZW5zc2guY29tAAAAIBabcdefghijklmnopqrstuvwxyz0123456789ABCD';
    expect(withheldText(`${cert} deploy@ci`, ctx)).toBe(`${cert} deploy@ci`);
    const out = withheldText(`${cert} cert pw=${V}`, ctx);
    expect(out).not.toContain(V);
    expect(out.startsWith(cert)).toBe(true);
  });

  it('reads a name as a screen does: invisible characters are gone before any decision', () => {
    expect(screenText(`DB_PASS${cgj}WORD`)).toBe('DB_PASSWORD');
    expect(isSecretNamed(`DB_PASS${cgj}WORD`)).toBe(true);
  });

  it('is idempotent and the placeholder is made of typed tokens', () => {
    const mark = withheldMark({ kind: 'docker', action: 'set_env', field: 'result' });
    expect(withheldText(mark, ctx)).toBe(mark);
  });
});

describe('serving a row stored raw before the rule withholds it (no migration)', () => {
  it('masks a stored session text, a stored object and a stored note', () => {
    for (const line of ['mysql -uroot -pFk12Secret987', 'the DB password is Fk12Secret987']) {
      expect(maskedByOrderRules(`ok\n${line}\ndone`, { action: 'session', field: 'output' })).toBe(
        'ok\n[withheld: session output, unknown shape]\ndone',
      );
    }
    expect(JSON.stringify(maskedObject({ [`DB_PASS${cgj}WORD`]: 'Secret123' }))).not.toContain(
      'Secret123',
    );
    expect(maskedByOrderRules(polish, { field: 'note' })).toBe('[withheld: note, unknown shape]');
  });
});

describe('secret-named keys', () => {
  it.each([
    'DB_PASSWORD',
    'API_TOKEN',
    'dbPw',
    'apiKey',
    'SECRET_KEY',
    'AWS_CRED',
    'DATABASE_DSN',
    'passwd',
  ])('%s is secret-named', (k) => expect(isSecretNamed(k)).toBe(true));
  it.each(['replicas', 'image', 'keyspace', 'DATABASE_HOST', 'monkeys', 'publicKey'])(
    '%s is not',
    (k) => expect(isSecretNamed(k)).toBe(false),
  );
});

// ISS-1960: a grant's uuid, a credential handle and a short prose approver note are typed shapes, so a
// revoked grant's history row reads whole (its link to the grant, its note) and not withheld.
describe('a grant link, a handle and an approver note read whole in the server history (ISS-1960)', () => {
  const grantId = '0ac7d571-43b0-448a-b2fe-be2130fd7f35';
  const at = { kind: 'coolify', action: 'revoke_access', field: 'params' };

  it('keeps the grant uuid and the handle of a revoke row, and its other typed fields', () => {
    const params = { grantId, kind: 'app_token', scope: { apps: ['sidpeak-staging-backend'] } };
    expect(maskedObject(params, at)).toEqual(params);
    expect(
      withheldText('revoked app_token credential forge_at_2577120c6889ce7b; 0 open sessions cut', {
        ...at,
        field: 'result',
      }),
    ).toContain('forge_at_2577120c6889ce7b');
    expect(withheldText('forge_ro_0a1b2c3d', { ...at, field: 'result' })).toBe('forge_ro_0a1b2c3d');
  });

  it('keeps a short prose note of an approver, slashes and quoted names included', () => {
    const note =
      'approved on sight under the owner’s delegation: sidpeak staging deploy/logs only, proof of c11/c26 for ISS-1960/BC-28 (BC-28), `no per-call approval`';
    const note_ctx = { kind: 'app_token', action: 'grant', field: 'note' };
    expect(maskedByOrderRules(note, note_ctx)).toBe(note);
  });

  it('still withholds a note that carries a value, and a uuid-shaped key as a secret-named field', () => {
    const note_ctx = { kind: 'app_token', action: 'grant', field: 'note' };
    for (const value of ['password=hunter2hunter2', `the key is ${V}`, `token/${V}`])
      expect(maskedByOrderRules(value, note_ctx), value).toMatch(/withheld|Filtered|filtered/);
    expect(JSON.stringify(maskedObject({ grantId, apiToken: grantId }, at))).toContain(
      'secret-named field',
    );
    // the relaxed rule is the note's own: the same prose in a result field stays withheld
    expect(
      withheldText('approved on sight: ISS-1960/BC-28 only', { ...at, field: 'result' }),
    ).toContain('withheld');
  });
});

describe('the history and the order door read a secret name by one rule (ISS-1960)', () => {
  const at = { kind: 'k8s', action: 'set_env', field: 'after' };
  it('withholds the credential names and shows the settings whole', () => {
    for (const k of ['SECRET_KEY_BASE', 'SESSION_SECRET_VALUE', 'DB_PASSWORD', 'API_TOKEN'])
      expect(JSON.stringify(maskedObject({ [k]: '98127312' }, at)), k).toContain(
        'secret-named field',
      );
    const legal = {
      PASSWORD_MIN_LENGTH: '12',
      PASSWORD_FILE: '/run/secrets/pw',
      TOKEN_TTL_SECONDS: '3600',
      PWD: '/srv/app',
      DB_URL_NOPW: 'postgres://db.internal:5432/hub',
    };
    expect(maskedObject(legal, at)).toEqual(legal);
  });
});

describe('a log read is shown whole unless a line looks like a credential (ISS-1960 c1)', () => {
  const logs = { kind: 'k8s', action: 'logs', field: 'result' };
  const plain = [
    '2026-12-19T10:00:01Z INFO server listening on 0.0.0.0:8080',
    'GET /health 200 3ms "Mozilla/5.0 (X11; Linux)"',
    'request id req-1234 done in 12ms for user 42 (build 2026.12.19-rc1)',
    'Connected to database "main", pool size=10 (Fk12 is the build tag)',
  ];

  it('keeps ordinary lines whole', () => {
    expect(withheldText(plain.join('\n'), logs)).toBe(plain.join('\n'));
  });

  it.each([
    ['a token prefix', `retry with ghp_${'a1B2c3D4'.repeat(4)} failed`],
    ['URL userinfo', 'connecting postgres://app:Fk12Secret987@db.internal:5432/main'],
    ['a secret-named assignment', 'env DB_PASSWORD=Fk12Secret987 loaded'],
    ['a password label', 'password: Fk12Secret987!'],
    ['a client password flag', 'exec mysql -uroot -pFk12Secret987 db'],
    ['a long password flag', 'start --password Fk12Secret987 now'],
    ['a prose password', 'the DB password is now Fk12Secret987'],
    ['a generated value in any language', 'mật khẩu db là Fk12Secret987'], // i18n-allow: the judge's Vietnamese plant
    ['an assignment inside an assignment', 'OPTS=pass=Fk12Secret987'],
  ])('masks %s as a whole line with a typed marker', (_n, line) => {
    const out = withheldText(`before ok\n${line}\nafter ok`, logs);
    expect(out).not.toContain('Fk12Secret987');
    expect(out).not.toContain('ghp_');
    expect(out).toBe('before ok\n[withheld: k8s logs result, secret-shaped]\nafter ok');
    expect(withheldText(out, logs)).toBe(out);
  });

  it('keeps every other action typed-only, so a write result is not read as a log', () => {
    const out = withheldText('the DB password is Fk12Secret987', { ...logs, action: 'set_env' });
    expect(out).toBe('[withheld: k8s set_env result, unknown shape]');
  });
});

describe('names and argument vectors an approver needs read whole (ISS-1960 c1, c2)', () => {
  const ctxSet = { kind: 'k8s', action: 'set_env', field: 'result' };
  it('shows an env variable name and an image digest, never its value', () => {
    const digest = `sha256:${'ab12'.repeat(16)}`;
    expect(withheldText(`set DB_HOST API_URL image ${digest}`, ctxSet)).toBe(
      `set DB_HOST API_URL image ${digest}`,
    );
    expect(withheldObject({ env: { DB_HOST: 'x', DB_PASSWORD: V } }, ctxSet)).toEqual({
      env: { DB_HOST: 'x', DB_PASSWORD: '[withheld: k8s set_env result, secret-named field]' },
    });
    expect(withheldText(`DB_HOST=${V}`, ctxSet)).not.toContain(V);
  });

  it('shows an allowlisted argv whole and withholds one the client rows do not list', () => {
    const ok = ['kubectl', 'get', 'pods'];
    const ctxCmd = { kind: 'k8s', action: 'set_command', field: 'after' };
    expect(withheldObject({ command: ok }, ctxCmd)).toEqual({ command: ok });
    const bad = withheldObject({ command: ['sh', '-c', `echo ${V}`] }, ctxCmd);
    expect(JSON.stringify(bad)).not.toContain(V);
  });

  it("shows a workload snapshot's commands whole per container, and withholds one the client rows do not list (ISS-1847 c7)", () => {
    const ctxCmd = { kind: 'k8s', action: 'set_command', field: 'before' };
    const ok = ['php', 'artisan', 'queue:work', '--tries=3'];
    const snap = (c: unknown) => ({ replicas: 1, commands: { worker: c, sidecar: null } });
    expect(withheldObject(snap(ok), ctxCmd)).toEqual(snap(ok));
    const bad = withheldObject(snap(['sh', '-c', `echo ${V}`]), ctxCmd);
    expect(JSON.stringify(bad)).not.toContain(V);
  });
});

describe('a failed order shows why it failed (ISS-1960 c1, c2)', () => {
  const at = { kind: 'coolify', action: 'deploy', field: 'result' };
  it('reads <CODE>: <detail> for a known code', () => {
    const raw = 'AGENT_COOLIFY_REFUSED: application sidpeak-staging answered 422 on deploy';
    expect(withheldFailure(raw, at)).toBe(raw);
    expect(withheldFailure('AGENT_ACTION_UNSUPPORTED', at)).toBe('AGENT_ACTION_UNSUPPORTED');
  });
  it('masks a detail holding a credential-shaped token and keeps the code', () => {
    const out = withheldFailure('AGENT_COOLIFY_REFUSED: token Fk12Secret987 rejected', at);
    expect(out).toBe('AGENT_COOLIFY_REFUSED: [withheld: coolify deploy result, secret-shaped]');
    expect(withheldFailure(out, at)).toBe(out);
  });
  it('keeps a failure with no known code under the typed-shape rule', () => {
    expect(withheldFailure(`boom ${V} happened`, at)).not.toContain(V);
  });
});

describe('an image reference with a tag and a timestamped backup name read whole (ISS-1960)', () => {
  const status = { kind: 'docker', action: 'status', field: 'result' };
  const logs = { kind: 'docker', action: 'logs', field: 'result' };
  const whole = [
    'ghcr.io/sidcorp/crm:V1.2.3',
    'registry.example.com:5000/crm/chrome:Rel2024A',
    'image: sidcorp/crm:Release_7',
    'db-2026-12-18T23:00:00Z.sql.gz',
    '/var/backups/db/dump-20261218T230000Z.tar.zst',
    'size 12345 file backup-2026-12-18T23:00:00Z.sql.gz',
  ];
  it.each(whole)('shows %s whole as a status and as a log', (line) => {
    expect(withheldText(line, status)).toBe(line);
    expect(withheldText(line, logs)).toBe(line);
  });
  it('shows a bare stamped name whole in a log, where it read as a generated value', () => {
    expect(withheldText('backup-20261218T230000Z', logs)).toBe('backup-20261218T230000Z');
  });
  it('still withholds a credential shaped like those', () => {
    const plants = [
      'password=Abcd1234Efgh',
      'sidcorp/crm:Xk9fQ2mZp7Lw4RtYb8Nc3VhJ6',
      'pg-Ab3dEf9hIj2026-12-18T23:00:00Z',
      'admin:Secret123',
      'ghcr.io/sidcorp/crm:Token2024X',
      'db-2026-12-18T23:00:00Z.Xk9fQ2mZp7Lw.gz',
    ];
    for (const line of plants) {
      expect(withheldText(line, status), line).toContain('[withheld');
    }
    expect(withheldText('password=Abcd1234Efgh', logs)).toContain('[withheld');
  });
});

describe('a deploy before and after keeps the whole image (ISS-1847 BC-7)', () => {
  const at = (field: string) => ({ kind: 'docker', action: 'deploy', field });
  const digest = `sha256:${'ab12'.repeat(16)}`;
  it.each([
    { image: `registry.example.com/epod@${digest}` },
    { image: 'ghcr.io/sidcorp/epod:v1.4.2', imageId: digest },
    { image: 'sidcorp/sso', tag: 'v2.0.1', imageId: digest },
  ])('reads %o whole', (value) => {
    expect(withheldObject(value, at('after'))).toEqual(value);
  });
  it('still withholds an image reference that carries a credential', () => {
    const out = withheldObject(
      { image: 'user:Secret123@registry.example.com/epod:v1' },
      at('after'),
    ) as { image: string };
    expect(out.image).toContain('[withheld');
  });
});

describe('the rows of a typed data read are shown whole, a credential in one is not (ISS-1847)', () => {
  const shown = (line: string) =>
    withheldText(line, { kind: 'k8s', action: 'data_read', field: 'result' });
  it.each([
    'site_status: 1 row(s)',
    'id: 20437; site: MefYu; platform: Etsy; status: Suspended; active: yes; changed: 2026-12-21 22:00:00',
    'id: 2; origin: 551002; reference: 88; status: Awaiting Shipment; created: 2026-12-21 05:00:00; modified: none; shipped: none',
    'id: 1; code: site.platform_token_expired; title: Platform token expired for MefYu; severity: critical; subject: site 20437; times: 14; first_seen: 2026-12-19 00:00:00; last_seen: 2026-12-22 23:00:00; resolved: none; muted_until: none',
  ])('%s', (line) => {
    expect(shown(line)).toBe(line);
  });
  it('withholds a row that carries a credential', () => {
    expect(shown(`id: 1; title: auth_token=shpat_${'0123456789abcdef'.repeat(2)}`)).toMatch(
      /^\[withheld:/,
    );
  });
});

describe('ISS-2189: the cut marker and the restart sentence an agent writes reach the screen whole', () => {
  it('keeps the exec cut marker and the restart counts sentence, and withholds nothing of them', () => {
    const marker =
      '[cut: last 48 of 300 lines shown (3600 of 9000 characters); the rest is not kept, rerun the command narrower to read it: pipe it through grep, or head -n or tail -n for another part]';
    expect(withheldText(marker, { kind: 'k8s', action: 'exec', field: 'result' })).toBe(marker);
    const sentence =
      'deployment/worker restarted; rollout complete. Restarts of the 2 pods that served before: 171. Restarts of the 2 pods serving now: 0';
    expect(withheldText(sentence, { kind: 'k8s', action: 'restart', field: 'result' })).toBe(
      sentence,
    );
  });
});

describe('a JSON log line is read field by field (ISS-2095 c21, FB-1512)', () => {
  const logs = { kind: 'docker', action: 'logs', field: 'result' };
  const epod = {
    level: 'warn',
    time: '2026-12-26T06:41:12.512Z',
    caller: 'media/delete.go:88',
    msg: 'CLOUDFLARE_API_TOKEN is not set, skipping CDN purge',
    url: 'https://cdn.epod.example/media/2026/12/a1b2c3d4.jpg',
  };
  it('shows the ePOD line that only names a credential variable whole', () => {
    const line = JSON.stringify(epod);
    expect(withheldText(line, logs)).toBe(line);
  });
  it('masks only the field holding a value, nested ones included, and keeps the rest readable', () => {
    const shown = withheldText(
      JSON.stringify({ ...epod, ctx: { env: { CLOUDFLARE_API_TOKEN: V } }, note: `key ${V}` }),
      logs,
    );
    expect(shown).not.toContain(V);
    const read = JSON.parse(shown);
    expect(read).toMatchObject({
      level: 'warn',
      caller: epod.caller,
      msg: epod.msg,
      url: epod.url,
    });
    expect(read.ctx.env.CLOUDFLARE_API_TOKEN).toContain('[withheld');
    expect(read.note).toContain('[withheld');
  });
  it('masks a line that is not JSON, or is cut off mid-JSON, as it did before', () => {
    expect(withheldText(`CLOUDFLARE_API_TOKEN=${V}`, logs)).toContain('[withheld');
    const cut = `{"level":"warn","msg":"token ${V}","url":"https://cdn.epod.exam`;
    expect(withheldText(cut, logs)).toBe(withheldMark(logs, 'secret-shaped'));
  });
});

describe('ISS-2323: a rollback record shows the image it kept, and a backup names its file', () => {
  const at = { kind: 'docker', action: 'rollback', field: 'after' };
  const short = 'sha256:cef36607cef3';
  const full = `sha256:${'cef36607'.repeat(8)}`;
  const commit = 'af3e9c1d0e4b5a6978877665544332211fedcba9';

  it.each([
    ['a docker image id cut to 12 hex', { imageId: short }],
    ['a whole image id beside the kept one', { imageId: full, kept: { imageId: full } }],
    ['a host-built image tagged by a commit that starts with a letter', { image: `w8kc:${commit}` }],
    ['a library image with a word tag', { images: { web: 'nginx:alpine' } }],
    ['a container whose name reads as a secret', { images: { 'auth-token': `ghcr.io/o/a@${full}` } }],
    ['the pinned ids of the pods', { imageIds: { web: `registry.test:5000/o/a@${full}` } }],
  ])('keeps %s', (_n, object) => {
    expect(withheldObject(object, at)).toEqual(object);
  });

  it('keeps the result line that names the two images', () => {
    for (const line of [
      `api of compose project epod rolled back to the retained image: ${short} -> ${full}`,
      `sso runs kept image ${commit} (${short}), read back from its container`,
      `deployment/web rolled back to the spec recorded 2026-12-19T02:13:52Z (images web=w8kc:${commit}); rollout complete`,
    ]) {
      expect(withheldText(line, { ...at, field: 'result' })).toBe(line);
    }
  });

  it('keeps the dump file name the agent writes, beside its size and sha256', () => {
    const after = {
      file: 'epod-crm_prod-2026-12-19T07-56-00-000Z.dump',
      bytes: 443890232,
      sha256: 'f2'.repeat(32),
      entries: 3537,
    };
    expect(withheldObject(after, { ...at, action: 'backup_db' })).toEqual(after);
  });

  it('names what it withholds under an image field: not an image reference', () => {
    const out = withheldObject(
      { image: `admin:${V}`, images: { web: `the password is ${V}` }, imageId: V },
      at,
    );
    expect(JSON.stringify(out)).not.toContain(V);
    expect(out).toEqual({
      image: '[withheld: docker rollback after, not an image reference]',
      images: { web: '[withheld: docker rollback after, not an image reference]' },
      imageId: '[withheld: docker rollback after, not an image reference]',
    });
  });
});
