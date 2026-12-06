/**
 * Before a ship only harm that cannot be undone is read (ISS-1638, REQ-122 BC-14): a leaked secret, a
 * movement of money, destroyed data. An additive migration, ordinary code and an auth change are not
 * harms here.
 *
 * @direct-test-of packages/core/src/release-batch/irreversible-harm.ts
 */

import { describe, expect, it } from 'vitest';
import { irreversibleHarmIn } from './irreversible-harm.js';

const kinds = (path: string, content: string) =>
  irreversibleHarmIn([{ path, content }]).map((h) => h.kind);

describe('irreversibleHarmIn', () => {
  it('names a secret written into the change', () => {
    expect(kinds('src/a.ts', "const k = 'AKIAABCDEFGHIJKLMNOP';")).toEqual(['leaked-secret']);
    expect(kinds('src/a.ts', 'api_key = "abcdefghijklmnopqrstuvwxyz012345"')).toEqual([
      'leaked-secret',
    ]);
    expect(kinds('src/a.ts', '-----BEGIN RSA PRIVATE KEY-----')).toEqual(['leaked-secret']);
  });

  it('names a call that moves money', () => {
    expect(kinds('src/pay.ts', 'await stripe.payouts.create({ amount })')).toEqual([
      'money-movement',
    ]);
  });

  it('names a destructive migration and asks for its dry run against a copy', () => {
    const [h] = irreversibleHarmIn([
      {
        path: 'drizzle/migrations/0800_x.sql',
        content: 'ALTER TABLE a ADD x int;\nDROP TABLE old;',
      },
    ]);
    expect(h).toMatchObject({ kind: 'destructive-data', line: 2 });
    expect(h?.why).toContain('copy');
    expect(kinds('drizzle/migrations/0801_y.sql', 'TRUNCATE logs;')).toEqual(['destructive-data']);
    expect(kinds('drizzle/migrations/0802_z.sql', 'UPDATE users SET plan = 1;')).toEqual([
      'destructive-data',
    ]);
  });

  it('lets additive migrations, bounded writes, auth changes and plain code through', () => {
    expect(
      kinds(
        'drizzle/migrations/0803_a.sql',
        'CREATE TABLE t (id uuid);\nALTER TABLE t ADD c text;',
      ),
    ).toEqual([]);
    expect(
      kinds('drizzle/migrations/0804_b.sql', 'UPDATE users SET plan = 1 WHERE plan IS NULL;'),
    ).toEqual([]);
    expect(kinds('src/auth/guard.ts', 'if (!user.canWrite) throw new Error("no");')).toEqual([]);
  });
});
