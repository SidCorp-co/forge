// @direct-test-of packages/core/src/mcp/scenarios-room-grounding.ts
// @direct-test-of packages/core/src/support/rest-cards.ts
// @direct-test-of packages/core/src/support/reply-audit/judge.ts
// ISS-2092 c10 and c11, replayed: each correction of a room reply that FB-1223 and FB-1068 carry, the
// SidGrowth view-only account case and the mail-vault key rotation, paraphrased from their records.
// A scenario is replayed on the text each who answers reads (the draft-check card the master reads
// before a post, the master's room guide, the room agent's guide); a reply is replayed through the
// code lines of the room audit, bad and good. Each `it` names one expectation, so the run's report
// reads as the replay's pass or fail line by line.

import { describe, expect, it } from 'vitest';
import {
  DISPATCH_GUIDE,
  guideWithCards,
  ROOM_AGENT_GUIDE,
} from '../../tests/helpers/room-agent-guide.fixture.js';
import { replayScenario, teachingOf } from '../lessons/index.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { everyCard } from '../mcp/card-ledger.js';
import { cardTextOf } from '../mcp/card-scenarios.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { GROUNDING_SCENARIOS, OWNER_DECISION_SCENARIOS } from '../mcp/scenarios-room-grounding.js';
import { codeFindings, type TurnReads } from './reply-audit/judge.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });

const flat = (s: string) => s.split(/\s+/).join(' ');
const cardTeaching = (id: string) => {
  const card = everyCard().find((c) => c.id === id);
  if (!card) throw new Error(`no card ${id} is served`);
  return flat(teachingOf(cardTextOf(card)));
};
const READERS: Record<string, string> = {
  'the master’s draft-check card': cardTeaching(
    'POST /api/projects/:id/support/master-draft-checks',
  ),
  'the master’s room guide': flat(DISPATCH_GUIDE.body),
  'the room agent’s guide': flat(guideWithCards(ROOM_AGENT_GUIDE)),
};
const OWNER_READERS: Record<string, string> = {
  'the case card': cardTeaching('support.case_read'),
  'the master’s room guide': flat(DISPATCH_GUIDE.body),
};

const READ: TurnReads = { thisTurn: true, earlierAt: null, looked: false, handedOn: false };
const audit = (text: string, reads: Partial<TurnReads> = {}, roomKind = 'operations' as const) =>
  codeFindings({ text, roomKind, apiHosts: [], reads: { ...READ, ...reads } }).map((f) => f.line);

describe('c10: room replies are grounded (FB-1223, FB-1068)', () => {
  for (const scenario of GROUNDING_SCENARIOS) {
    for (const [reader, teaching] of Object.entries(READERS)) {
      it(`${scenario.name} — taught in ${reader}`, () => {
        const run = replayScenario(scenario, teaching);
        expect(run.passed, run.reason).toBe(true);
      });
    }
  }

  it('an approximate count said as exact is named by the room audit, and worded as inferred it is not', () => {
    const exact = 'The change touched 120 orders.';
    expect(audit(exact, { inference: 'fact' })).toContain('accurate');
    const inferred = 'About 120 orders, in the 40 I read; not counted exactly.';
    expect(audit(inferred, { inference: 'marked' })).not.toContain('accurate');
  });

  it('one update posted a second time in its thread is named one_voice, and a follow-up with news is not', () => {
    const again = 'Production update: the export fix is live for every site.';
    expect(audit(again, { answeredBefore: true, followUp: 'repeat' })).toContain('one_voice');
    const news = 'One more: the Hanoi site picked it up after its restart.';
    expect(audit(news, { answeredBefore: true, followUp: 'news' })).not.toContain('one_voice');
  });
});

describe('c11: the owner gets only his decisions (SidGrowth, mail-vault 2026-12-16)', () => {
  for (const scenario of OWNER_DECISION_SCENARIOS) {
    for (const [reader, teaching] of Object.entries(OWNER_READERS)) {
      it(`${scenario.name} — taught in ${reader}`, () => {
        const run = replayScenario(scenario, teaching);
        expect(run.passed, run.reason).toBe(true);
      });
    }
  }

  it('the SidGrowth reply putting a reversible choice to the owner is named decides_reversible', () => {
    const asked =
      'A view-only account for the new analyst:\n1) a view-only account of their own\n2) share the existing login\nI recommend 1.';
    expect(audit(asked)).toContain('decides_reversible');
  });

  it('the SidGrowth reply that settles it and reports the undo is named nothing', () => {
    const done =
      'Done: the analyst has a view-only account of their own. To undo it, remove the account under Members.';
    expect(audit(done)).not.toContain('decides_reversible');
  });

  it('the mail-vault production key rotation put to the owner as options before any act is named nothing', () => {
    const ask =
      'Rotate the production mail-vault key? Stored mail encrypted under the old key cannot be undone if it is lost.\n1) rotate tonight after a backup\n2) keep the current key\nI recommend 1.';
    expect(audit(ask)).not.toContain('decides_reversible');
  });
});
