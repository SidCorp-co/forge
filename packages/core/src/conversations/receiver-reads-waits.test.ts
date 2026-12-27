// @direct-test-of packages/core/src/conversations/receiver-reads.ts
// ISS-2111 criterion 13: a wait whose work is done reads settled, and the receiver's turn lists only live waits.
import { describe, expect, it, vi } from 'vitest';

const node = (id: string, kind: string, state: string, at: string) => ({
  id,
  kind,
  state,
  statement: id,
  fields: {},
  parent: null,
  conversation: 'c1',
  lastTouchedAt: at,
});

vi.mock('../db/client.js', () => ({ db: {} }));
vi.mock('./tree-shared.js', () => ({ channelOf: async () => ({ id: 'c1', siblings: [] }) }));
vi.mock('./tree-read.js', () => ({
  readEveryNode: async () => [
    node('wait-open', 'wait', 'open', '2026-12-24T01:00:00Z'),
    node('wait-done', 'wait', 'closed', '2026-12-24T02:00:00Z'),
    node('wait-dropped', 'wait', 'dropped', '2026-12-24T02:30:00Z'),
    node('question-closed', 'question', 'closed', '2026-12-24T03:00:00Z'),
  ],
  readOpenAsks: async () => [],
  readEffectiveDecisions: async () => [],
  readBranch: async () => ({ ok: false }),
}));

const { receiverStateOf } = await import('./receiver-reads.js');

describe('the receiver is handed live waits only', () => {
  it('lists an open wait and a closed question, never a wait that was closed or dropped', async () => {
    const state = await receiverStateOf('c1');
    expect(state.points.map((p) => p.node).sort()).toEqual(['question-closed', 'wait-open']);
  });
});
