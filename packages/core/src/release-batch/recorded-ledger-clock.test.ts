/**
 * ISS-2188: the ledger row of a recorded release stamps startedAt and settledAt from one clock, so an
 * attempt never settles before it started (FlexCore 0.5.0: settled .862, started .886).
 *
 * @direct-test-of packages/core/src/release-batch/recorded.ts
 */
import { describe, expect, it, vi } from 'vitest';

const inserted: Record<string, unknown>[] = [];
vi.mock('../db/client.js', () => ({
  db: { insert: () => ({ values: async (v: Record<string, unknown>) => void inserted.push(v) }) },
}));

import { writeLedger } from './recorded.js';

describe('writeLedger', () => {
  it('stamps startedAt no later than settledAt', async () => {
    await writeLedger('r1', {
      commit: null,
      outcome: { identity: null, readings: [], health: null },
      account: 'a',
      providerRef: null,
      how: 'landed',
      branch: 'dev',
      version: '0.5.0',
    });
    const row = inserted[0] as { startedAt: Date; settledAt: Date };
    expect(row.startedAt).toBeInstanceOf(Date);
    expect(row.startedAt.getTime()).toBeLessThanOrEqual(row.settledAt.getTime());
  });
});
