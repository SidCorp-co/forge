// @direct-test-of packages/core/src/guides/room-agent-guide.ts
// @direct-test-of packages/core/src/support/reply-card.ts
// @direct-test-of packages/core/src/support/work-cards.ts
// @direct-test-of packages/core/src/support/prompt.ts
// @direct-test-of packages/core/src/support/room-cards.ts
// ISS-1502 (FB-887, L-189): three room replies failed audit by telling an act asked for ("the master
// is deploying", a sync "running") as an act running. The guide's Answering section, the support.reply
// and support.releases cards and the opening line the agent reads as it writes say a request is told
// as asked, and running or deployed only from a read of this turn or the act's own answer.

import { describe, expect, it } from 'vitest';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { agentOpening } from '../support/prompt.js';
import { REPLY_CARD } from '../support/reply-card.js';
import { ROOM_ACT_CARDS } from '../support/room-cards.js';
import { WORK_ACT_CARDS } from '../support/work-cards.js';
import { getGuide } from './registry.js';
import { servedGuideBody } from './served.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });
const guide = getGuide('room-agent');
const flat = (text: string) => text.split(/\s+/).join(' ');
const prose = flat(guide ? servedGuideBody(guide) : '');
const NEVER = 'never as "is deploying", "is running" or "is live"';
const NEVER_CARD = 'never “is deploying” or “is live”';

describe('the room agent never tells an act asked for as an act running (ISS-1502, L-189)', () => {
  it('guide: an act asked for is said as asked until a read of this turn or the act answer says so', () => {
    expect(prose).toContain(
      'or an act only asked for (a deploy requested or agreed, a sync sent to stg)',
    );
    expect(prose).toContain(
      `is said plainly as not confirmed now or as asked, ${NEVER}, until a read of this turn or the act's own answer says so`,
    );
    // one sentence: the old "say plainly you have not confirmed now" is no longer a sentence of its own
    expect(prose).not.toContain('say plainly you have not confirmed now');
    expect(prose).not.toContain('running, deployed or on production is said only from');
  });

  it('support.reply card: the live-state line carries the asked-act rule in one sentence', () => {
    const line = flat(REPLY_CARD.practice.join(' '));
    expect(line).toContain(`is said as asked, ${NEVER_CARD}`);
    expect(line).toContain('else not confirmed now; an act only asked for');
    expect(line).not.toContain('or said plainly not confirmed now');
  });

  it('support.releases card: done/live is said from a read, an asked act as asked', () => {
    const when = WORK_ACT_CARDS.releases.situations[0];
    expect(when?.do).toContain('is said as asked, never running');
    expect(when?.do).toContain('an act only asked for');
  });

  it('opening line: an act only asked for is told as asked, never as running', () => {
    const opening = agentOpening({
      projectName: 'P',
      product: null,
      channels: ['g1'],
      ownerMode: false,
    }).join('\n');
    expect(opening).toContain('or an act only asked for, is said plainly');
    expect(opening).toContain('never “is deploying” or “is live”');
    expect(opening).not.toContain('What none of these reached, say plainly is not confirmed now.');
  });
});

// ISS-1513 (FB-895, L-9): a technical claim no read or test reached was said as fact; the guide and the
// audit's accurate card now name those claims and the way to say them
describe('the room agent tells an untested technical claim as expected, not as fact (ISS-1513, L-9)', () => {
  it('guide: such a claim is said as expected and not yet tested, naming the confirming test', () => {
    expect(prose).toContain(
      'A technical claim no read or test of this turn reached (what a change will do, how an outside product behaves, what you can or cannot do) is said as expected and not yet tested, naming the test that would confirm it, until a test of this turn shows it.',
    );
  });

  it("reply audit's accurate card names the same kinds of claim", () => {
    const audit = flat(ROOM_ACT_CARDS.audit.practice.join(' '));
    expect(audit).toContain(
      'or a claim no read or test reached (a change’s effect, an outside product, what you can do) told as fact',
    );
  });
});
