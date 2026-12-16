/**
 * Before a ship only harm that cannot be undone is read (ISS-1638, REQ-122 BC-14): a leaked secret, a
 * movement of money, destroyed data. An additive migration, ordinary code and an auth change are not
 * harms here.
 *
 * @direct-test-of packages/core/src/release-batch/irreversible-harm.ts
 */

import { describe, expect, it } from 'vitest';
import { harmBlocks, irreversibleHarmIn } from './irreversible-harm.js';

// Fixtures are joined from parts so this file holds no literal the harm check would grade on its own diff.
const AWS_KEY = `AKIA${'ABCDEFGHIJKLMNOP'}`;
const PEM_HEADER = `-----BEGIN ${'RSA PRIVATE KEY'}-----`;
const PAYOUT = `await stripe.${'payouts'}.create({ amount })`;

const kinds = (path: string, content: string) =>
  irreversibleHarmIn([{ path, content }]).map((h) => h.kind);

describe('irreversibleHarmIn', () => {
  it('names a secret written into the change', () => {
    expect(kinds('src/a.ts', `const k = '${AWS_KEY}';`)).toEqual(['leaked-secret']);
    expect(kinds('src/a.ts', 'api_key = "abcdefghijklmnopqrstuvwxyz012345"')).toEqual([
      'leaked-secret',
    ]);
    expect(kinds('src/a.ts', PEM_HEADER)).toEqual(['leaked-secret']);
  });

  it('names a call that moves money', () => {
    expect(kinds('src/pay.ts', PAYOUT)).toEqual(['money-movement']);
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

  it('reads no statement in a SQL comment, and keeps the line of a real one after it', () => {
    expect(
      kinds(
        'drizzle/migrations/0804_b.sql',
        'CREATE TABLE t (id uuid);\n-- ROLLBACK: DROP TABLE t;\n/* TRUNCATE t;\n*/',
      ),
    ).toEqual([]);
    const [h] = irreversibleHarmIn([
      {
        path: 'drizzle/migrations/0805_c.sql',
        content: '-- note\n/* a\nb */\nDROP TABLE old;',
      },
    ]);
    expect(h).toMatchObject({ kind: 'destructive-data', line: 4 });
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

  it('grades a generic credential literal in a test file below a leaked secret, and never blocks on it (ISS-1658)', () => {
    const lit = 'api_key = "abcdefghijklmnopqrstuvwxyz012345"';
    const vendor = `const k = '${AWS_KEY}';`;
    expect(kinds('src/a.test.ts', lit)).toEqual(['test-literal']);
    expect(kinds('src/__tests__/a.ts', lit)).toEqual(['test-literal']);
    expect(irreversibleHarmIn([{ path: 'src/a.spec.ts', content: lit }]).some(harmBlocks)).toBe(
      false,
    );
    expect(kinds('src/a.ts', lit)).toEqual(['leaked-secret']);
    expect(irreversibleHarmIn([{ path: 'src/a.ts', content: lit }]).every(harmBlocks)).toBe(true);
    expect(kinds('src/a.test.ts', vendor)).toEqual(['leaked-secret']);
    // a private-key refusal test holds the armour with a placeholder body: named, never blocking (FB-1150)
    expect(kinds('src/a.test.ts', `${PEM_HEADER}\nabc\n`)).toEqual(['test-literal']);
    expect(kinds('src/a.ts', `${PEM_HEADER}\nabc\n`)).toEqual(['leaked-secret']);
    expect(kinds('src/a.test.ts', `${PEM_HEADER}\n${'A'.repeat(70)}`)).toEqual(['leaked-secret']);
  });
});
