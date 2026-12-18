// @direct-test-of packages/core/src/servers/rules.ts
import { describe, expect, it } from 'vitest';
import { reportObjectFault, reportTextFault, secretFault, textSecretFault } from './rules.js';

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

// Round 8 (jdfb7): a credential in an object KEY is text too, and a refusal never echoes what it refused.
describe('a credential in a key is refused as a value is, and no refusal path echoes it (BC-8)', () => {
  const token = `gh${'p_'}0123456789abcdefghijABCDEFGHIJ012345`;
  const keyed: Record<string, unknown>[] = [
    { 'postgres://app:Secret123@db:5432/hub': 'url' },
    { 'creds admin/Secret123': true },
    { env: { 'REDIS_URL=redis://:Secret123@cache:6379': 'x' } },
    { env: { [token]: 'x' } },
    { env: { [`GITHUB_TOKEN=${token}`]: 'x' } },
  ];

  it('refuses a key that is a credential in a report and in an order, by name', () => {
    for (const object of keyed) {
      for (const refusal of [
        reportObjectFault(object, 'after'),
        secretFault(object, 'params', true),
      ]) {
        expect(refusal?.code, JSON.stringify(object)).toBe('SERVER_COMMAND_PARAM_SECRET');
        const text = JSON.stringify(refusal);
        expect(text).not.toContain('Secret123');
        expect(text).not.toContain('0123456789abcdef');
        expect(refusal?.path).toContain('<key #0>');
      }
    }
  });

  it('keeps the name of a plain key in a path, and passes plain keys', () => {
    expect(secretFault({ env: { DB_PASSWORD: 'x' } }, 'params', true)?.path).toBe(
      '/params/env/DB_PASSWORD',
    );
    expect(secretFault({ env: { ACCOUNT: 'admin/Secret123' } }, 'params', true)?.path).toBe(
      '/params/env/ACCOUNT',
    );
    expect(
      secretFault({ env: { 'app:Release2024': 'x', ACCOUNT_PATH: 'billing/Version2' } }, 'p', true),
    ).toBeNull();
  });
});

describe('a session text stored before the masking is masked again when read (BC-8)', () => {
  it('masks a stored kubectl line with a literal secret, and leaves a plain line alone', async () => {
    const { maskedByOrderRules } = await import('./sessions.js');
    expect(maskedByOrderRules('kubectl set env deploy/hub DB_PASSWORD=Secret123')).not.toContain(
      'Secret123',
    );
    expect(maskedByOrderRules('kubectl get pods -n hub')).toBe('kubectl get pods -n hub');
  });
});

// ISS-1847: the infra agent's app_token result named the broker handle after the word token, and core refused it.
describe('an app_token result names the grant and its apps, never a token-looking handle', () => {
  const handle = 'forge_at_0123456789abcdef';
  it('refuses the old prose and takes the reworded one', () => {
    expect(
      reportTextFault(`broker token ${handle} for app-a (deploy, logs), ends 2026-12-19`, '/result')
        ?.code,
    ).toBe('SERVER_COMMAND_PARAM_SECRET');
    expect(
      reportTextFault(
        `deploy broker access for app-a (deploy, logs), ends 2026-12-19; the grantee reads the handoff file at /var/lib/forge/${handle}.env on this host`,
        '/result',
      ),
    ).toBeNull();
  });
});
