// ISS-1837: a `judged-after-release` field names live criteria; what no release could read is refused by name.
//
// @direct-test-of packages/core/src/issues/record-events/write.ts
// @direct-test-of packages/core/src/issues/record-events/after-release.ts

import { AFTER_RELEASE_FIELD, afterReleaseNumbers } from '@forge/contracts/record-events';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../db/client.js', () => ({ db: {} }));
vi.mock('../criteria/store.js', () => ({
  listCriteria: vi.fn(async () => [{ n: 1 }, { n: 2 }]),
}));
vi.mock('../../messaging/record-screen.js', () => ({ recordRefusals: vi.fn(async () => []) }));
vi.mock('./store.js', async (orig) => ({
  ...(await orig<typeof import('./store.js')>()),
  writeRecordEvent: vi.fn(async (e: unknown) => e),
}));

import { writeScreenedRecordEvent } from './write.js';

const write = (fields: { key: string; value: string }[]) =>
  writeScreenedRecordEvent({
    projectId: 'p',
    issueId: 'i',
    actor: { type: 'user', id: 'u', agency: 'agent' } as never,
    kind: 'decision',
    contract: 1,
    fields,
  } as never);

describe('afterReleaseNumbers', () => {
  it('reads positive whole numbers, and nothing else', () => {
    expect(afterReleaseNumbers('2, 3,2')).toEqual([2, 3]);
    for (const bad of ['', '0', 'two', '1.5', '1,,2', '-1'])
      expect(afterReleaseNumbers(bad)).toBeNull();
  });
});

describe('a decision carrying judged-after-release', () => {
  const why = { key: 'why', value: 'only production serves the webhook' };
  it('is written for a live criterion with a why', async () => {
    await expect(write([why, { key: AFTER_RELEASE_FIELD, value: '2' }])).resolves.toBeDefined();
  });
  it('is refused by name for a criterion the issue does not hold', async () => {
    await expect(write([why, { key: AFTER_RELEASE_FIELD, value: '3' }])).rejects.toMatchObject({
      refusals: [{ code: 'EVENT_AFTER_RELEASE_INVALID' }],
    });
  });
  it('is refused by name with no why, or a value that is no criterion number', async () => {
    await expect(write([{ key: AFTER_RELEASE_FIELD, value: '1' }])).rejects.toMatchObject({
      refusals: [{ code: 'EVENT_AFTER_RELEASE_INVALID' }],
    });
    await expect(write([why, { key: AFTER_RELEASE_FIELD, value: 'all' }])).rejects.toMatchObject({
      refusals: [{ code: 'EVENT_AFTER_RELEASE_INVALID' }],
    });
  });
});
