// @direct-test-of packages/core/src/support/blocked-read-replies.ts
// @direct-test-of packages/core/drizzle/migrations/0768_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql
// ISS-1561 (owner ruling 2026-12-04, REQ-117): a room agent that answers "cannot / look it up yourself"
// after one blocked read, without asking its master, is planted as synthetic replies and seen red naming
// its rule; the text that teaches the other way is pinned sentence by sentence. The replay reads reply
// records, which hold no search of a thread, so that sentence is pinned in the served text, not measured.

import { readFileSync } from 'node:fs';
import { ruleLedgerCheck } from '@forge/contracts/rule-card';
import { describe, expect, it } from 'vitest';
import { guideWithCards, ROOM_AGENT_GUIDE } from '../../tests/helpers/room-agent-guide.fixture.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { actCard } from './act-cards.js';
import {
  BLOCKED_READ_RULE,
  type BlockedReadTurn,
  blockedReadFindings,
  saysCannot,
} from './blocked-read-replies.js';
import { type DailyBarsDeps, runDailyBars } from './reply-bars-daily.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });
const flat = (s: string) => s.split(/\s+/).join(' ');

const turn = (over: Partial<BlockedReadTurn> = {}): BlockedReadTurn => ({
  room: 'room-a',
  text: 'I could not open the vendor site or its docs, blocked from my machine; the project sources hold no doc on it; please look it up yourself.',
  tools: ['read'],
  masterAnswered: false,
  ...over,
});

describe('a "cannot" after one blocked read with no ask of the master is named', () => {
  it('planted: the synthetic reply goes red naming its room and rule', () => {
    expect(blockedReadFindings([turn()])).toEqual([
      expect.objectContaining({ room: 'room-a', rule: BLOCKED_READ_RULE }),
    ]);
  });

  it('holds where the turn asked the master, or a master answer reached the thread first', () => {
    expect(blockedReadFindings([turn({ tools: ['read', 'case_say'] })])).toEqual([]);
    expect(blockedReadFindings([turn({ masterAnswered: true })])).toEqual([]);
  });

  it('holds for a reply that says no such thing, and counts one finding per room', () => {
    expect(blockedReadFindings([turn({ text: 'The export has the size column again.' })])).toEqual(
      [],
    );
    const two = blockedReadFindings([turn(), turn(), turn({ room: 'room-b' })]);
    expect(two.map((f) => f.room)).toEqual(['room-a', 'room-b']);
    expect(two[0]?.detail).toMatch(/^2 reply/);
  });

  it('reads the same words in Vietnamese', () => {
    expect(saysCannot('Mình không mở được trang đó, bạn tự tra giúp nhé.')).toBe(true); // i18n-allow: Vietnamese room text
    expect(saysCannot('Đã có tài khoản test cho PGPrints.')).toBe(false); // i18n-allow: Vietnamese room text
  });

  it('is observed first in the daily run, a repeat is warned (REQ-117), and nothing is reopened', async () => {
    const rows: { room: string; rule: string; day: string }[] = [];
    const reopened: string[] = [];
    const run = (day: number) =>
      runDailyBars({
        now: () => new Date(Date.UTC(2026, 11, day, 12)),
        projects: async () => ['p1'],
        rooms: async () => [],
        cases: async () => ({ perCase: [], questions: 0, readable: 0, readableCases: [] }),
        records: async () => [],
        ideas: async () => [],
        handIdeas: async () => 0,
        ruleCheck: async () => ruleLedgerCheck([]),
        debt: async () => ({ total: 0 }) as never,
        judge: async () => ({ breaches: [], unjudged: 0 }),
        blocked: async () => [turn()],
        owners: async () => ['issue-a'],
        reopen: async ({ issueId }) => {
          reopened.push(issueId);
          return 'reopened';
        },
        store: {
          exists: async (p) =>
            rows.some((r) => r.room === p.room && r.rule === p.rule && r.day === p.day),
          brokeBefore: async (p) =>
            rows.some((r) => r.room === p.room && r.rule === p.rule && r.day < p.day),
          save: async (p) => void rows.push(p),
        },
      } satisfies DailyBarsDeps);
    const first = await run(3);
    expect(first.breaches.map((b) => [b.room, b.rule, b.stage])).toEqual([
      ['room-a', BLOCKED_READ_RULE, 'observed'],
    ]);
    const second = await run(5);
    expect(second.breaches.map((b) => b.stage)).toEqual(['warned']);
    expect(reopened).toEqual([]);
  });
});

const GUIDE = flat(guideWithCards(ROOM_AGENT_GUIDE));
const cardText = (act: Parameters<typeof actCard>[0]) => flat(JSON.stringify(actCard(act)));

// each sentence the room agent follows, pinned: removing one turns its test red
describe('the room agent is taught to work a blocked read with its master before it answers', () => {
  it('a blocked read, a missing permission or no doc in its sources is a reason to ask the master', () => {
    expect(GUIDE).toContain(
      'A blocked or refused read, a missing permission and "no doc in my sources" are reasons to hand it on in a case with support.case_say, never an answer',
    );
    expect(GUIDE).toContain(
      'it reaches deeper than your tools (wider tools, a browser, the checkout, readable profiles, its earlier research)',
    );
  });

  it('before asking anyone, it searches the thread history and its kept notes', () => {
    expect(GUIDE).toContain(
      "Before you ask anyone, search this thread's own history and your kept notes for the same subject (support.thread, support.search)",
    );
  });

  it('a "cannot" is a worked conclusion, said after the master also could not', () => {
    expect(GUIDE).toContain(
      'A "cannot" reply is a worked conclusion: it follows a case round (support.case_say, then support.case_wait or support.case_read) on that need that came back unable',
    );
  });

  it('then ONE choice with a recommendation goes to the technical thread, never "look it up yourself" to the person', () => {
    expect(GUIDE).toContain(
      "raise ONE short choice with your recommendation in the project's technical thread (a case waiting on the owner with support.case_say, then support.ask_owner, support.technical)",
    );
    expect(GUIDE).toContain('never tell the person in the room to look it up themselves');
  });

  it('one post per turn, an acknowledgement is a reaction', () => {
    expect(GUIDE).toContain('One post per turn; an acknowledgement is a reaction (support.react)');
  });

  it('the cards a blocked agent reads say the same, and not "say you cannot" alone', () => {
    expect(cardText('case_say')).toContain(
      'a read is blocked, a permission is missing or no doc is in your sources',
    );
    expect(cardText('reply')).toContain(
      'where you cannot look or read, hand it on in a case with support.case_say first, then one line naming what is missing',
    );
    expect(cardText('look')).toContain(
      'hand it on in a case (support.case_say) to look or to grant it first',
    );
  });
});

// ISS-1561 c1: the class, not the instance. No served card, brief or scenario of a room agent tells it
// to answer "cannot" or "I do not know" where a read is blocked: that is a case for its master.
describe('no served room text tells the agent to say it cannot, where its master could read', () => {
  const files = [
    'room-cards.ts',
    'work-cards.ts',
    'sheet-cards.ts',
    'look-cards.ts',
    'prompt.ts',
    '../mcp/scenarios-room.ts',
    '../mcp/scenarios-support.ts',
  ];
  it.each(files)('%s', (file) => {
    const text = readFileSync(new URL(file, import.meta.url), 'utf8');
    expect(text).not.toMatch(/say (?:you|it) cannot tell|say you do not know|look it up yourself/i);
  });
});

// ISS-1561 6b, 6c (owner 2026-12-04): a "handed on" claim with no case behind it, and a key or
// credential the agent could not read put to the owner as "possibly empty", are named in the daily run
// and warned on a repeat; neither refuses or edits a reply. Synthetic replays of the gwork and gateway
// wording.
describe('a handed-on claim and a hidden value put to the owner are named (ISS-1561 6b, 6c)', () => {
  const handed = turn({
    text: '6 điểm đã chuyển sang sửa rồi ạ, anh chờ giúp em nhé.', // i18n-allow: a synthetic reply in the words being policed
    tools: ['read'],
  });
  const hidden = turn({
    text: 'AI gateway key có thể đang trống, anh kiểm tra giúp em được không?', // i18n-allow: a synthetic reply in the words being policed
    tools: ['read'],
  });

  it('planted: the gwork reply that says six points were handed on with no case_say goes red', async () => {
    const { handedClaimFindings, HANDED_CLAIM_RULE } = await import('./blocked-read-replies.js');
    expect(handedClaimFindings([handed])).toEqual([
      expect.objectContaining({ room: 'room-a', rule: HANDED_CLAIM_RULE }),
    ]);
    expect(handedClaimFindings([{ ...handed, tools: ['read', 'case_say'] }])).toEqual([]);
  });

  it('planted: the reply that puts a hidden gateway key to the owner as possibly empty goes red', async () => {
    const { hiddenValueFindings, HIDDEN_VALUE_RULE } = await import('./blocked-read-replies.js');
    expect(hiddenValueFindings([hidden])).toEqual([
      expect.objectContaining({ room: 'room-a', rule: HIDDEN_VALUE_RULE }),
    ]);
    expect(hiddenValueFindings([{ ...hidden, tools: ['case_say'] }])).toEqual([]);
    expect(
      hiddenValueFindings([turn({ text: 'Key đã được master xác nhận là chưa set.', tools: [] })]), // i18n-allow: a synthetic reply in the words being policed
    ).toEqual([]);
  });

  it('is observed first and warned on a repeat in the daily run, reopening nothing', async () => {
    const rows: { room: string; rule: string; day: string }[] = [];
    const reopened: string[] = [];
    const run = (day: number) =>
      runDailyBars({
        now: () => new Date(Date.UTC(2026, 11, day, 12)),
        projects: async () => ['p1'],
        rooms: async () => [],
        cases: async () => ({ perCase: [], questions: 0, readable: 0, readableCases: [] }),
        records: async () => [],
        ideas: async () => [],
        handIdeas: async () => 0,
        ruleCheck: async () => ruleLedgerCheck([]),
        debt: async () => ({ total: 0 }) as never,
        judge: async () => ({ breaches: [], unjudged: 0 }),
        blocked: async () => [handed, hidden],
        owners: async () => ['issue-a'],
        reopen: async ({ issueId }) => {
          reopened.push(issueId);
          return 'reopened';
        },
        store: {
          exists: async (p) =>
            rows.some((r) => r.room === p.room && r.rule === p.rule && r.day === p.day),
          brokeBefore: async (p) =>
            rows.some((r) => r.room === p.room && r.rule === p.rule && r.day < p.day),
          save: async (p) => void rows.push(p),
        },
      } satisfies DailyBarsDeps);
    expect((await run(3)).breaches.map((b) => [b.rule, b.stage])).toEqual([
      ['claim_without_case', 'observed'],
      ['secret_asked_as_empty', 'observed'],
    ]);
    expect((await run(5)).breaches.map((b) => b.stage)).toEqual(['warned', 'warned']);
    expect(reopened).toEqual([]);
  });
});

describe('the room agent is taught the hand-over and the hidden value (ISS-1561 6b, 6c)', () => {
  it('names both in the guide it reads', () => {
    const guide = flat(guideWithCards(ROOM_AGENT_GUIDE));
    expect(guide).toContain(
      'Say a matter has gone on to someone (sent, passed or moved) only once a case carries its content on (support.case_say)',
    );
    expect(guide).toContain(
      'ask the owner for a credential only once the case answers that it is not set',
    );
  });
});

// ISS-1580 (owner 2026-12-04): a how-to reply earns its steps. A reply with steps and neither a
// `support.look` walk nor a case behind its turn is flagged by name (observe, then warn), never refused.
describe('how-to steps with neither a walk nor a checked answer are flagged (ISS-1580)', () => {
  const steps =
    'Anh vào menu Cài đặt, bấm nút Lưu, rồi bước 2 chọn tab Phòng.\n1. Mở trang\n2. Bấm Lưu'; // i18n-allow: a synthetic reply in the words being policed

  it('planted: the reply with steps and no walk goes red naming its room and rule', async () => {
    const { stepsUnverifiedFindings, STEPS_UNVERIFIED_RULE } = await import(
      './blocked-read-replies.js'
    );
    expect(stepsUnverifiedFindings([turn({ text: steps, tools: ['read'] })])).toEqual([
      expect.objectContaining({ room: 'room-a', rule: STEPS_UNVERIFIED_RULE }),
    ]);
  });

  it('holds where the turn walked the screen, or asked in a case, and for a reply with no steps', async () => {
    const { stepsUnverifiedFindings } = await import('./blocked-read-replies.js');
    expect(stepsUnverifiedFindings([turn({ text: steps, tools: ['look'] })])).toEqual([]);
    expect(stepsUnverifiedFindings([turn({ text: steps, tools: ['case_say'] })])).toEqual([]);
    expect(stepsUnverifiedFindings([turn({ text: 'Đã sửa xong rồi ạ.', tools: [] })])).toEqual([]); // i18n-allow: a synthetic reply that passes
  });

  it('is taught in both guides', () => {
    expect(flat(guideWithCards(ROOM_AGENT_GUIDE))).toContain(
      'A how-to is walked before it is sent',
    );
    expect(flat(guideWithCards(ROOM_AGENT_GUIDE))).toContain(
      'checked against the code and not walked',
    );
  });
});
