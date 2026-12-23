// ISS-2045 criterion 1: a project master reads a draft against the room-reply shape; the session's own
// draft_check refused it SUPPORT_NOT_THE_ROOM_SESSION.
// @direct-test-of packages/core/src/support/master-draft-check.ts

import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ reach: vi.fn() }));
vi.mock('./master-post.js', () => ({ masterReach: m.reach, TOOL: 'master_post' }));
vi.mock('./room-decision-search.js', () => ({
  findRoomDecisions: async () => ({ ok: true, value: { about: '', decisions: [] } }),
}));

import { masterDraftCheck } from './master-draft-check.js';

const actor = { userId: 'u', projectId: 'p' };
const team = { room: { rid: 'OPS', kind: 'operations' } };

beforeEach(() => {
  vi.resetAllMocks();
  m.reach.mockResolvedValue({ rooms: [team], own: [team], followed: [] });
});

describe('a master reads a draft', () => {
  it('red: a seven-line report is flagged by name, and nothing is refused', async () => {
    const out = await masterDraftCheck(actor, { draft: '1\n2\n3\n4\n5\n6\n7' });
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.value.flags.join(' ')).toMatch(/it runs 7 lines/);
  });

  it('red: a question with options and no recommendation is flagged', async () => {
    const out = await masterDraftCheck(actor, { draft: 'Which?\n1) A - cheap\n2) B - slow' });
    expect(out.ok && out.value.flags.join(' ')).toMatch(/no line recommending/);
  });

  it('green: a short outcome keeps the shape', async () => {
    const out = await masterDraftCheck(actor, { draft: 'Done: live.' });
    expect(out.ok && out.value.flags).toEqual([]);
  });

  it('an operations room reads the lower 3-line bar', async () => {
    const out = await masterDraftCheck(actor, { draft: 'a\nb\nc\nd' });
    expect(out.ok && out.value.flags.join(' ')).toMatch(/over the 3-line limit/);
  });

  it('a room it does not post in is refused by name', async () => {
    const out = await masterDraftCheck(actor, { draft: 'x', rid: 'NOPE' });
    expect(out.ok).toBe(false);
  });
});
