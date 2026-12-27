// @direct-test-of packages/core/src/support/master-draft-earlier.ts
// @direct-test-of packages/core/src/support/master-draft-check.ts
// The draft check names the master's own earlier posts and says when it could not read the thread (FB-1313).

import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ rows: vi.fn() }));
vi.mock('../db/client.js', () => ({
  db: {
    select: () => ({
      from: () => ({
        innerJoin: () => ({ where: () => ({ orderBy: () => ({ limit: m.rows }) }) }),
        where: () => ({}),
      }),
    }),
  },
}));
vi.mock('./master-post.js', () => ({ TOOL: 'master_post' }));
vi.mock('./post-reach.js', () => ({
  masterReach: async () => ({ rooms: [{ room: { rid: 'OPS', kind: 'operations' } }] }),
}));
vi.mock('./released-claim.js', () => ({ postClaimRefusal: async () => null }));
vi.mock('./screen.js', () => ({ keyPrefixesFor: async () => ['ISS'] }));
vi.mock('./master-draft-notice.js', () => ({
  noticeLinesOfThread: async () => [],
  noticeLinesMissing: () => [],
  noticeMissingNote: () => '',
}));
vi.mock('./master-post-matter.js', () => ({ toldNote: async () => '' }));
vi.mock('./untracked-take.js', () => ({
  untrackedInThread: async () => [],
  untrackedTakeNote: () => '',
}));

import { masterDraftCheck } from './master-draft-check.js';

const actor = { userId: 'u', projectId: 'p' };
const check = async (draft = 'The export is fixed.') => {
  const out = await masterDraftCheck(actor, { draft, rid: 'OPS', thread: 't1' });
  return out.ok ? out.value : null;
};
const line = (over: object) => ({
  tool: 'master_post',
  projectId: 'p',
  forProject: null,
  at: new Date('2026-12-24T09:46:00Z'),
  text: 'The export is fixed and live for every store that asked for it last week, try again.',
  ...over,
});

beforeEach(() => {
  m.rows.mockReset();
});

describe('the draft check shows what the master already posted in the thread (ISS-2287 c23, c24, c25)', () => {
  it('names each earlier post by time and first words, and refuses nothing', async () => {
    m.rows.mockResolvedValue([line({}), line({ forProject: 'other', text: 'not mine' })]);
    const out = await check();
    expect(out?.note).toContain('2026-12-24T09:46:00.000Z "The export is fixed and live for');
    expect(out?.note).not.toContain('not mine');
  });

  it.each([
    ['an empty record', () => m.rows.mockResolvedValue([])],
    [
      'a read that fails',
      () =>
        m.rows.mockImplementation(async () => {
          throw new Error('unreadable');
        }),
    ],
  ])('says in plain words that the lines could not be read: %s', async (_, plant) => {
    plant();
    expect((await check())?.note).toContain('could not be read');
  });
});
