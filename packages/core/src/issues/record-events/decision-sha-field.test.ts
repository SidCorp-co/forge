// ISS-1554 (FB-908, L-59): a decision whose field holds a commit sha is written at the record door, and
// a refusal at that door names its rule and the field's pointer, never a bare MESSAGE_REFUSED.
//
// @direct-test-of packages/core/src/issues/record-events/write.ts
// @direct-test-of packages/core/src/messaging/contract.ts

import { describe, expect, it, vi } from 'vitest';

vi.mock('../../db/client.js', () => ({ db: {} }));
vi.mock('./store.js', async (orig) => ({
  ...(await orig<typeof import('./store.js')>()),
  writeRecordEvent: vi.fn(async (e: unknown) => e),
}));

import { ASK_RECORD_FIELDS, DECISION_RECORD_FIELDS } from '@forge/contracts/record-events';
import { messageRefused } from '../../messaging/contract.js';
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

const OPEN_FIELDS = DECISION_RECORD_FIELDS.filter(
  (k) => k !== 'judged-after-release' && k !== 'until' && k !== 'answers',
);
const fieldsWith = (key: string, value: string) =>
  (ASK_RECORD_FIELDS as readonly string[]).includes(key)
    ? ASK_RECORD_FIELDS.map((k) => ({ key: k, value: k === key ? value : 'x' }))
    : key === 'record-by'
      ? [
          { key: 'why', value: 'x' },
          { key, value },
        ]
      : [{ key, value }];

describe('a decision with a commit sha in a field', () => {
  it.each(OPEN_FIELDS)(
    'is written when its `%s` field names a short and a whole sha',
    async (key) => {
      await expect(
        write(fieldsWith(key, 'landed in 3641ba2, whole 3641ba21fec5096e2d1a91a40f2d9e50e9239068')),
      ).resolves.toBeDefined();
    },
  );
});

describe('a refusal at the record-event door', () => {
  it('answers MESSAGE_REFUSED with the rule, the shape, the door and the pointer of the field', () => {
    const refused = messageRefused(
      'record-event-write',
      [
        {
          rule: 'SOME_RULE',
          why: 'the `why` field holds x',
          quote: 'x',
          shape: 'a shape',
          example: 'an example',
        },
      ],
      '/fields',
    );
    expect(refused.refusals).toHaveLength(1);
    const [row] = refused.refusals;
    expect(row?.path).toBe('/fields');
    expect(row?.detail).toContain('the `why` field holds x');
    expect(row?.detail).toContain('rule SOME_RULE');
    expect(row?.detail).toContain('shape: a shape');
    expect(row?.detail).toContain('door record-event-write');
  });
});
