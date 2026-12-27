// @direct-test-of packages/core/src/pipeline/answer-resume.ts
// ISS-2153: answering a park whose left status is `reopen` resumes it with the answer as the reason the guard reads.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { reasonFault } from '../issues/transition-faults.js';

const state = vi.hoisted(() => ({
  handler: null as null | ((p: Record<string, unknown>) => Promise<void>),
  moves: [] as { to: string; options: Record<string, unknown> }[],
  recorded: [] as unknown[],
  limits: 0,
}));

vi.mock('../outbox/index.js', () => ({
  consume: (event: string, c: { handle: (p: Record<string, unknown>) => Promise<void> }) => {
    if (event === 'question.answered') state.handler = c.handle;
  },
}));
vi.mock('../lib/advisory-lock.js', () => ({ lockXact: async () => {} }));
vi.mock('../db/client.js', () => ({
  db: {
    transaction: async (run: (tx: unknown) => unknown) => run({}),
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            state.limits += 1;
            return state.limits % 2 === 1
              ? [{ id: 'i1', projectId: 'p1', status: 'needs_info', reopenCount: 0 }]
              : [];
          },
        }),
      }),
    }),
  },
}));
vi.mock('../issues/index.js', () => ({
  accountActor: async (id: string) => ({ type: 'user', id }),
  readWorkState: async () => ({ leftStatus: 'reopen' }),
  transitionIssueStatus: async (_i: unknown, to: string, _a: unknown, options: never) => {
    state.moves.push({ to, options });
  },
}));
vi.mock('./autonomous-project.js', () => ({ isAutonomousProject: async () => true }));
vi.mock('./ports.js', () => ({
  answeredHoldOf: async () => null,
  answeredResumeOf: async () => null,
  answerParkFromComment: async () => {},
  recordAnswerResume: async (_q: string, r: unknown) => {
    state.recorded.push(r);
  },
  postIssueNoticeOnce: async () => {},
  resolveSessionSend: async () => ({ outcome: 'gone' }),
}));

const { registerAnswerResume } = await import('./answer-resume.js');

describe('an answered park returning to reopen', () => {
  beforeEach(() => {
    state.moves.length = 0;
    state.recorded.length = 0;
    state.limits = 0;
  });

  it('carries the answer as the reason the transition guard reads', async () => {
    registerAnswerResume();
    await state.handler?.({
      issueId: 'i1',
      questionId: 'q1',
      body: 'use the second option, then rebuild',
      answeredBy: 'u1',
    });
    const move = state.moves[0];
    expect(move?.to).toBe('reopen');
    const reason = move?.options.transitionReason as string;
    expect(reason).toContain('use the second option, then rebuild');
    expect(
      reasonFault({ from: 'needs_info', to: 'reopen', agency: 'human', transitionReason: reason }),
    ).toBeNull();
    expect(state.recorded[0]).toMatchObject({ kind: 'resumed', to: 'reopen' });
  });
});
