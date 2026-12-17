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
