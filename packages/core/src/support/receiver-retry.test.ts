// @direct-test-of packages/core/src/support/receiver-retry.ts
// ISS-2190: a message failed by the receiver timeout while its session was reaped is retried while tries are left.
import { describe, expect, it } from 'vitest';
import { splitOverdue } from './receiver-retry.js';
import { MASTER_POST, postAnswersMessage, postSettlesFailed } from './thread-answer.js';

const at = (id: string, attempt: number) => ({
  id,
  output: { receiver: { state: 'receiving', attempt } },
});

describe('an overdue receiving row', () => {
  it('is retried on its first attempt and failed once RECEIVER_TRIES are spent', () => {
    const { again, spent } = splitOverdue([at('m1', 1), at('m2', 2), at('m3', 3)], 2);
    expect(again.map((r) => r.id)).toEqual(['m1']);
    expect(spent.map((r) => r.id)).toEqual(['m2', 'm3']);
  });
  it('counts a row with no mark as no attempt spent', () => {
    expect(splitOverdue([{ id: 'x', output: null }], 2).again).toHaveLength(1);
  });
  it('fails every row when no tries exist (boundary)', () => {
    expect(splitOverdue([at('m', 0)], 0).spent).toHaveLength(1);
  });
});

// ISS-2190: the settle rule of a failed message is the owed read's rule, one function (`postSettlesFailed` extends
// `postAnswersMessage` and is what `receiver-retry.ts` calls over the rows it loads), not a second copy in SQL.
describe('a failed message is settled by the owed read’s rule', () => {
  const message = { id: 'm1', createdAt: new Date('2026-12-24T10:00:00Z'), projects: ['p-orvio'] };
  const post = (o: {
    tool?: string | null;
    answers?: string[];
    project?: string | null;
    at?: string;
  }) => ({
    at: new Date(o.at ?? '2026-12-24T10:05:00Z'),
    tool: o.tool === undefined ? MASTER_POST : o.tool,
    answers: o.answers ?? [],
    project: o.project === undefined ? 'p-orvio' : o.project,
  });
  it('agrees with postAnswersMessage wherever a post names the message or its project', () => {
    for (const p of [
      post({ answers: ['m1'] }),
      post({}),
      post({ answers: ['other'] }),
      post({ project: 'p-x' }),
    ]) {
      const placed = new Set<string>();
      expect(postSettlesFailed(p, message, placed)).toBe(postAnswersMessage(p, message));
    }
  });
  it('lets an earlier placed message of the post’s project settle it, as the SQL did, and nothing else', () => {
    const named = post({ answers: ['other'], project: 'p-late' });
    expect(postSettlesFailed(named, message, new Set())).toBe(false);
    expect(postSettlesFailed(named, message, new Set(['p-late']))).toBe(true);
    // a post that came BEFORE the message settles nothing, placed project or not
    expect(
      postSettlesFailed(
        post({ at: '2026-12-24T09:00:00Z', project: 'p-late' }),
        message,
        new Set(['p-late']),
      ),
    ).toBe(false);
    // a post that is no master's (a room agent's reply) settles it by being later
    expect(postSettlesFailed(post({ tool: null, project: null }), message, new Set())).toBe(true);
  });
});
