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
import { guideAsRead } from '../../tests/helpers/room-agent-guide.fixture.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { agentOpening } from '../support/prompt.js';
import { REPLY_CARD } from '../support/reply-card.js';
import { ROOM_ACT_CARDS } from '../support/room-cards.js';
import { WORK_ACT_CARDS } from '../support/work-cards.js';
import { servedGuideBody } from './served.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });
const guide = guideAsRead('room-agent');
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

const opening = agentOpening({
  projectName: 'P',
  product: null,
  channels: ['g1'],
  ownerMode: false,
}).join('\n');

// ISS-1608 (REQ-120): the speed rules (a message never waits, a reaction and one report, one post per
// fifteen minutes) applied to every asker alike, so the owner's and the technical thread's direct
// questions got a reaction or a quick line where an investigated answer was owed. The brief and the
// guide now teach investigate in full, answer once with the outcome, the reaction only acknowledging.
describe('the owner and the technical thread get an investigated answer, once (ISS-1608)', () => {
  it('opening line: a direct question of either is investigated in full and answered once', () => {
    expect(opening).toContain(
      'a direct question from the owner or the technical thread is investigated in full first, then answered once with the outcome',
    );
  });

  it('opening line: the reaction only acknowledges it and the post budget never leaves it unanswered', () => {
    expect(opening).toContain(
      'a reaction only acknowledges it, and the post budget never leaves it unanswered',
    );
    expect(opening).not.toContain('A message must never wait on you');
  });

  it('guide: the same teaching in the one place the cadence is written, no second rule beside it', () => {
    expect(prose).toContain(
      'The owner and the technical thread get an investigated answer, never a quick one: a direct question from either is worked in full (the checkout, logs, data, tests) before you post, in a background subagent as long as it takes, then answered ONCE with the outcome; the reaction is only the acknowledgement, and the post budget never leaves it unanswered: an owner who asks is the person writing again.',
    );
    expect(prose).not.toContain('The owner on the technical channel is told on the same cadence');
    expect(prose.match(/investigated answer/g)?.length).toBe(1);
  });
});

// ISS-1611 (lessons L-2 and L-3, FB-942, FB-943): an MR's status, a test review's gaps and a check time
// were stated from memory or an estimate. One teaching, merged into the read-this-turn lines and the
// doubt line (ISS-1580 steps-unverified is the how-to half of the same class), names the class once.
describe('a status, result, gap, count or time is stated only from a read of this turn (ISS-1611)', () => {
  const CLASS =
    'the status and scope of an MR from its diff and base, each gap of a test review re-checked against the code, a completion time from `date -u` or the CI log, never an estimate, a count from the read that gave it';

  it('opening line: the class is named once, with what was not read said as not read', () => {
    expect(opening).toContain(CLASS);
    expect(opening).toContain('what you did not read is said as not read');
    expect(opening.split(CLASS).length).toBe(2);
  });

  it('guide: the read-this-turn paragraph carries the rule once, none beside it in the doubt line', () => {
    const RULE =
      'A status, result, gap, count or time is stated only from a read or run of this turn: the status and scope of an MR from its diff and base, each gap of a test review re-checked against the code, a completion time from `date -u` or the CI log, never an estimate, a count from the read that gave it; what you did not read is not stated, and is said plainly as not confirmed now.';
    // the class is named in the guide itself (the brief is not served to a reader of the guide), once
    expect(prose).toContain(RULE);
    expect(prose.split(RULE).length).toBe(2);
    expect(prose).not.toContain('you did not read or run this turn is not stated');
    expect(prose).not.toContain('the class is named in your brief');
    expect(prose).not.toContain('never a line on what you did not check, open or see');
    expect(prose).toContain('A how-to is walked before it is sent');
  });
});
