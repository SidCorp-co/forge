// @direct-test-of packages/core/src/masters/owed-room-asks.ts
// @direct-test-of packages/core/src/support/access.ts
// FB-1473: a fact that changed nothing for the person named no call a master could close it with; the
// one text in reach taught support.silent, which only a room's own agent may call.

import { describe, expect, it } from 'vitest';
import { masterDoors } from '../support/access.js';
import { roomAsksLine } from './owed-room-asks.js';

const SETTLE =
  'POST /api/projects/:id/support/master-settles { rid, thread, messages, answer, reason }';

describe('a fact that changes nothing is closed by a call the master can make (FB-1473)', () => {
  const line = roomAsksLine([
    {
      id: 'f1',
      rid: 'r1',
      thread: 't1',
      question: 'the work you follow reached production',
      sinceMs: 60_000,
      heard: { author: 'Forge', messageId: null, edit: false, core: true },
    },
  ]);

  it('hands the master the settle call for it, naming the message that covers it', () => {
    expect(line).toContain('settle it with no post where it changes nothing');
    expect(line).toContain('master-settles -X POST');
    expect(line).toContain(
      'A fact Forge recorded that changes nothing for the person is settled by that same call, `answer` the message in the thread that already covers it',
    );
    expect(line).toContain("support.silent is a room's own agent's act, never yours");
  });

  it('names the settle call in the refusal a master gets from a room act', () => {
    expect(masterDoors('converted')).toContain(SETTLE);
    expect(masterDoors('either')).toContain(SETTLE);
  });
});
