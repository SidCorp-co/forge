// ISS-2129 criterion 5: a ruling recorded on an issue is found by the draft check, not only a room-decision row.
// @direct-test-of packages/core/src/support/master-draft-answered.ts

import { describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ decisions: vi.fn() }));
vi.mock('../db/client.js', () => ({
  db: {
    select: () => ({
      from: () => ({
        where: () => ({
          orderBy: () => ({
            limit: async () => [{ id: 'i1', n: 2138, title: 'Stale digest queue owner line' }],
          }),
        }),
      }),
    }),
  },
}));
vi.mock('../issues/record-events/decision-read.js', () => ({ reasonedDecisionsOn: m.decisions }));
vi.mock('./master-post.js', () => ({ TOOL: 'master_post' }));
vi.mock('./master-voice-asked.js', () => ({ ASKED_TOOL: 'master_asked' }));
vi.mock('./master-voice-asked-person.js', () => ({
  mentionedMemberIn: async () => null,
  roomOwnerLabel: async () => null,
}));
vi.mock('./room-decision-search.js', () => ({
  findRoomDecisions: async () => ({ ok: true, value: { about: '', decisions: [] } }),
}));

import { decidedAboutDraft } from './master-draft-answered.js';

const actor = { userId: 'u', projectId: 'p' };
const ruling = {
  id: 'd1',
  issueId: 'i1',
  at: new Date('2026-12-24T04:10:00Z'),
  actorType: 'user',
  actorId: 'a',
  decision: 'The stale digest goes to the queue owner as one line',
  why: 'a list in the owner room is noise',
  until: null,
  condition: null,
};

describe('the draft check reads decisions recorded on issues (ISS-2129 c5)', () => {
  it('red first: a re-ask of a ruled subject finds the issue decision', async () => {
    m.decisions.mockResolvedValue([ruling]);
    const out = await decidedAboutDraft(
      actor,
      'Should the stale digest go to the queue owner as a list?',
    );
    expect(out.map((d) => d.item)).toEqual(['ISS-2138']);
  });

  it('negative: a plain status draft, or an unrelated ask, finds nothing', async () => {
    m.decisions.mockResolvedValue([ruling]);
    expect(await decidedAboutDraft(actor, 'The stale digest queue owner line shipped.')).toEqual(
      [],
    );
    expect(await decidedAboutDraft(actor, 'Should we rotate the staging credential?')).toEqual([]);
  });
});
