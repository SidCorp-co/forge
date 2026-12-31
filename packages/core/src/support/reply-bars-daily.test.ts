// @direct-test-of packages/core/src/support/reply-bars-daily.ts
// @direct-test-of packages/core/src/cases/question-counts.ts
// ISS-1540 (REQ-117 BC-3): each rule's breach is planted and seen red naming its room and rule; the first
// breach is recorded, a repeat reopens, and the same day run twice does nothing the second time.

import { ruleLedgerCheck } from '@forge/contracts/rule-card';
import { describe, expect, it } from 'vitest';
import { type CaseLogMessage, caseQuestionFactsOf } from '../cases/question-counts.js';
import type { UnlinkedIdea } from './owner-ideas.js';
import { productDebtOf } from './product-debt.js';
import {
  type BarDayStore,
  caseBreaches,
  type DailyBarsDeps,
  runDailyBars,
} from './reply-bars-daily.js';
import { caseFiguresOf } from './reply-case-figures.js';
import type { RoomReplyMetrics } from './reply-metrics.js';

const NO_DEBT = {
  feedbackOpen: 0,
  feedbackUnlinked: 0,
  issuesOpen: 0,
  issuesUnlinked: 0,
  requirementsDraft: 0,
  requirementsAgreed: 0,
  workflowsNotUpdated: 0,
};

const T = (h: number) => new Date(Date.UTC(2026, 11, 3, h));
const msg = (seq: number, role: string, move: string, body: string, h = 5): CaseLogMessage => ({
  seq,
  role,
  move,
  body,
  at: T(h),
});
const WINDOW: [Date, Date] = [
  new Date(Date.UTC(2026, 11, 2, 12)),
  new Date(Date.UTC(2026, 11, 3, 12)),
];

describe('the case counts', () => {
  it('counts questions per case and none for a say', () => {
    const logs = new Map([
      [
        'c1',
        [
          msg(1, 'room_agent', 'wait', 'Which one?'),
          msg(2, 'master', 'say', 'This one.'),
          msg(3, 'room_agent', 'wait', 'And then?'),
        ],
      ],
      ['c2', [msg(1, 'room_agent', 'say', 'No question mark here')]],
    ]);
    const f = caseQuestionFactsOf(logs, ...WINDOW, new Set());
    expect(f.perCase).toEqual([{ caseId: 'c1', questions: 2 }]);
    expect(f.readable).toBe(0);
  });

  it('a question whose every key an earlier message already states is readable; one with a key nobody stated, or none, is not', () => {
    const logs = new Map([
      [
        'c1',
        [
          msg(1, 'master', 'say', 'ISS-1500 shipped in 0.14.0.', 4),
          msg(2, 'room_agent', 'wait', 'Did ISS-1500 ship in 0.14.0?'),
          msg(3, 'room_agent', 'wait', 'Did ISS-1501 ship?'),
          msg(4, 'room_agent', 'wait', 'Is it done?'),
        ],
      ],
    ]);
    const f = caseQuestionFactsOf(logs, ...WINDOW, new Set());
    expect(f).toMatchObject({ questions: 3, readable: 1, readableCases: ['c1'] });
    const withKnowledge = caseQuestionFactsOf(logs, ...WINDOW, new Set(['iss-1501']));
    expect(withKnowledge.readable).toBe(2);
  });

  it('planted: each case rule goes red naming its rule', () => {
    const logs = new Map([
      ['c1', [1, 2, 3, 4].map((i) => msg(i, 'room_agent', 'wait', `Question ${i}?`))],
    ]);
    const rules = caseBreaches(caseQuestionFactsOf(logs, ...WINDOW, new Set())).map((b) => b.rule);
    expect(rules).toEqual(['questions_per_case']);
    const readable = new Map([
      [
        'c1',
        [
          msg(1, 'master', 'say', 'REQ-9 is approved', 4),
          msg(2, 'room_agent', 'wait', 'Is REQ-9 approved?'),
        ],
      ],
    ]);
    expect(
      caseBreaches(caseQuestionFactsOf(readable, ...WINDOW, new Set())).map((b) => b.rule),
    ).toEqual(['readable_question']);
  });
});

const ROOM = (over: Partial<RoomReplyMetrics> = {}): RoomReplyMetrics => ({
  room: 'room-a',
  replies: 10,
  medianLength: 100,
  p90Length: 200,
  overLong: 0,
  shareOverLong: 0,
  screenAnswers: 0,
  screenAnswersWithImage: 0,
  flowAnswers: 0,
  flowAnswersWithImage: 0,
  maxPostsPerMessage: 0,
  images: 0,
  maxBurst: 1,
  hedged: 0,
  ledgered: 0,
  overBudget: 0,
  correctionPosts: 0,
  askOverLimit: 0,
  askWithoutRecommendation: 0,
  escalationPosts: 0,
  placePosts: 0,
  coordinationPosts: 0,
  uninvestigatedOutcomes: 0,
  unpostedTells: 0,
  editedTells: 0,
  lateEdits: 0,
  reuseHits: 0,
  ...caseFiguresOf([], undefined, 0),
  ...over,
});

function memory() {
  const rows: {
    room: string;
    rule: string;
    day: string;
    detail: string;
    stage: string;
    reopened: string[];
  }[] = [];
  const store: BarDayStore = {
    exists: async (p) =>
      rows.some((r) => r.room === p.room && r.rule === p.rule && r.day === p.day),
    brokeBefore: async (p) =>
      rows.some((r) => r.room === p.room && r.rule === p.rule && r.day < p.day),
    save: async (p) => void rows.push(p),
  };
  return { rows, store };
}

const run = (
  m: ReturnType<typeof memory>,
  day: number,
  rooms: RoomReplyMetrics[],
  extra: Partial<DailyBarsDeps> = {},
) => {
  const reopened: string[] = [];
  return runDailyBars({
    now: () => new Date(Date.UTC(2026, 11, day, 12)),
    projects: async () => ['p1'],
    rooms: async () => rooms,
    cases: async () => ({ perCase: [], questions: 0, readable: 0, readableCases: [] }),
    records: async () => [],
    ideas: async () => [],
    blocked: async () => [],
    handIdeas: async () => 0,
    handQuotes: async () => 0,
    ruleCheck: async () => ruleLedgerCheck([]),
    judge: async () => ({ breaches: [], unjudged: 0 }),
    mayReopen: async () => false,
    store: m.store,
    debt: async () => productDebtOf(NO_DEBT),
    owners: async () => ['issue-a'],
    reopen: async ({ issueId }) => {
      reopened.push(issueId);
      return 'reopened';
    },
    ...extra,
  }).then((outcome) => ({ outcome, reopened }));
};

describe('the daily run', () => {
  it('a room that holds its bars is recorded nowhere', async () => {
    const m = memory();
    const { outcome, reopened } = await run(m, 3, [ROOM()]);
    expect(outcome.breaches).toEqual([]);
    expect(m.rows).toEqual([]);
    expect(reopened).toEqual([]);
  });

  it('planted: each computational rule goes red naming its room and rule, observed the first day', async () => {
    const m = memory();
    const { outcome, reopened } = await run(m, 3, [
      ROOM({
        ledgered: 2,
        maxBurst: 3,
        overBudget: 1,
        askOverLimit: 1,
        askWithoutRecommendation: 1,
        escalationPosts: 1,
      }),
    ]);
    expect(outcome.breaches.map((b) => [b.room, b.rule, b.stage]).sort()).toEqual([
      ['room-a', 'ask_decisions', 'observed'],
      ['room-a', 'ask_recommendation', 'observed'],
      ['room-a', 'burst', 'observed'],
      ['room-a', 'escalation_post', 'observed'],
      ['room-a', 'ledger_text', 'observed'],
      ['room-a', 'over_budget', 'observed'],
    ]);
    expect(reopened).toEqual([]);
  });

  // owner 2026-12-04: red before the fix, a median of 900 and every reply over 600 was two breaches
  it('length is a diagnostic: a room of long, compliant replies is recorded nowhere, day after day', async () => {
    const m = memory();
    const long = ROOM({ medianLength: 900, p90Length: 2000, overLong: 10, shareOverLong: 1 });
    expect((await run(m, 3, [long])).outcome.breaches).toEqual([]);
    const next = await run(m, 4, [long]);
    expect(next.outcome.breaches).toEqual([]);
    expect(next.reopened).toEqual([]);
    expect(m.rows).toEqual([]);
  });

  it('a repeat reopens the owning issue; the same day run again does nothing', async () => {
    const m = memory();
    await run(m, 3, [ROOM({ ledgered: 1 })]);
    const second = await run(m, 4, [ROOM({ ledgered: 1 })]);
    expect(second.outcome.breaches).toEqual([
      {
        projectId: 'p1',
        room: 'room-a',
        rule: 'ledger_text',
        stage: 'reopened',
        reopened: ['issue-a'],
      },
    ]);
    expect(second.reopened).toEqual(['issue-a']);
    const again = await run(m, 4, [ROOM({ ledgered: 1 })]);
    expect(again.outcome.breaches).toEqual([]);
    expect(again.outcome.skipped).toBe(1);
    expect(again.reopened).toEqual([]);
    expect(m.rows).toHaveLength(2);
  });

  it('a case count breach goes through the same ladder under the cases room', async () => {
    const m = memory();
    const cases: DailyBarsDeps['cases'] = async () => ({
      perCase: [{ caseId: 'c1', questions: 5 }],
      questions: 5,
      readable: 1,
      readableCases: ['c1'],
    });
    const first = await run(m, 3, [], { cases });
    expect(first.outcome.breaches.map((b) => [b.room, b.rule, b.stage])).toEqual([
      ['cases', 'questions_per_case', 'observed'],
      ['cases', 'readable_question', 'observed'],
    ]);
    const second = await run(m, 5, [], { cases });
    expect(second.reopened).toEqual(['issue-a', 'issue-a']);
  });

  it('a project that cannot be read is logged and the error thrown after the rest ran', async () => {
    const m = memory();
    await expect(
      run(m, 3, [ROOM({ ledgered: 1 })], {
        projects: async () => ['bad', 'p1'],
        rooms: async (p) => {
          if (p === 'bad') throw new Error('planted read failure');
          return [ROOM({ ledgered: 1 })];
        },
      }),
    ).rejects.toThrow('planted read failure');
    expect(m.rows).toHaveLength(1);
  });
});

// ISS-1541 (REQ-117 BC-5, BC-6): observe, then warn; neither rule sends an issue back, a repeat included.
describe('the record bars in the daily run', () => {
  const idea = (thread: string): UnlinkedIdea => ({
    projectId: 'p1',
    roomId: 'r1',
    rid: 'owner-room',
    conversationId: null,
    thread,
    messageId: `m-${thread}`,
    at: new Date(Date.UTC(2026, 11, 1, 10)),
  });

  it('planted: a long quote in a record write goes red naming its rule and the record, and a repeat reopens nothing', async () => {
    const m = memory();
    const records: DailyBarsDeps['records'] = async () => [
      { ref: 'REQ-9 BC-2', writer: 'author u1' },
    ];
    const first = await run(m, 3, [], { records });
    expect(first.outcome.breaches.map((b) => [b.room, b.rule, b.stage])).toEqual([
      ['records', 'quoted_utterance', 'observed'],
    ]);
    expect(m.rows).toHaveLength(1);
    const second = await run(m, 4, [], { records });
    expect(second.outcome.breaches.map((b) => b.stage)).toEqual(['observed']);
    expect(second.reopened).toEqual([]);
  });

  it('planted: a long quote hands the Audit its owed rewrite, and a hand-on that fails neither loses the finding nor the day', async () => {
    const m = memory();
    const given: string[][] = [];
    const records: DailyBarsDeps['records'] = async () => [
      { ref: 'REQ-9 BC-2', writer: 'author u1' },
    ];
    const first = await run(m, 3, [], {
      records,
      handQuotes: async (_p, list) => {
        given.push(list.map((r) => r.ref));
        return list.length;
      },
    });
    expect(given).toEqual([['REQ-9 BC-2']]);
    expect(first.outcome.breaches.map((b) => b.rule)).toEqual(['quoted_utterance']);
    const failing = memory();
    const broke = await run(failing, 3, [], {
      records,
      ideas: async () => [idea('t1')],
      handQuotes: async () => {
        throw new Error('debt door down');
      },
      handIdeas: async () => {
        throw new Error('room down');
      },
    });
    expect(broke.outcome.breaches.map((b) => b.rule).sort()).toEqual([
      'owner_idea_unlinked',
      'quoted_utterance',
    ]);
  });

  it('planted: an owner idea with no record goes red naming its rule, hands the agent the owed idea, and reopens nothing', async () => {
    const m = memory();
    const handed: UnlinkedIdea[][] = [];
    const asked: Date[] = [];
    const deps: Partial<DailyBarsDeps> = {
      ideas: async (_p, _from, before) => {
        asked.push(before);
        return [idea('t1'), idea('t2')];
      },
      handIdeas: async (list) => {
        handed.push([...list]);
        return list.length;
      },
    };
    const first = await run(m, 3, [], deps);
    expect(first.outcome.breaches.map((b) => [b.room, b.rule, b.stage])).toEqual([
      ['owner-room', 'owner_idea_unlinked', 'observed'],
    ]);
    expect(handed[0]?.map((i) => i.thread)).toEqual(['t1', 't2']);
    // Thursday 3 December at noon: one working day back is Wednesday noon
    expect(asked[0]?.toISOString()).toBe('2026-12-02T12:00:00.000Z');
    const second = await run(m, 4, [], deps);
    expect(second.reopened).toEqual([]);
  });

  it('holds when nothing is quoted and no idea waits', async () => {
    const m = memory();
    const { outcome } = await run(m, 3, []);
    expect(outcome.breaches).toEqual([]);
  });
});

describe('the rule ledger check in the daily run', () => {
  const rule = (slug: string, card: unknown = null) => ({
    slug,
    title: slug,
    card,
    origin: 'project' as const,
  });
  const CARD = {
    violation: 'v',
    sensor: 's',
    level: 'refuse',
    threshold: 't',
    redTest: 'x-e2e',
    owner: 'delivery master',
  };

  it('planted: a rule with no card goes red naming its slug, observed, and a carded rule does not', async () => {
    const m = memory();
    const { outcome, reopened } = await run(m, 3, [], {
      ruleCheck: async () => ruleLedgerCheck([rule('zz-planted', null), rule('zz-held', CARD)]),
    });
    expect(outcome.breaches).toEqual([
      {
        projectId: 'p1',
        room: 'zz-planted',
        rule: 'rule_without_card',
        stage: 'observed',
        reopened: [],
      },
    ]);
    expect(m.rows[0]?.detail).toContain('zz-planted');
    expect(reopened).toEqual([]);
  });

  it('records a rule once a day, and a repeat the next day reopens nothing', async () => {
    const m = memory();
    const deps = { ruleCheck: async () => ruleLedgerCheck([rule('zz-planted')]) };
    await run(m, 3, [], deps);
    const again = await run(m, 3, [], deps);
    expect(again.outcome.breaches).toEqual([]);
    expect(again.outcome.skipped).toBe(1);
    const next = await run(m, 4, [], deps);
    expect(next.outcome.breaches.map((b) => b.stage)).toEqual(['observed']);
    expect(next.reopened).toEqual([]);
    expect(m.rows).toHaveLength(2);
  });

  it('holds when every rule holds a card', async () => {
    const m = memory();
    const { outcome } = await run(m, 3, [], {
      ruleCheck: async () => ruleLedgerCheck([rule('zz-held', CARD)]),
    });
    expect(outcome.breaches).toEqual([]);
  });
});

// ISS-1534 / ISS-1540 (owner 2026-12-04): the semantic judge joins the ladder, observe then warn, and reopens
// only once the owner has accepted its calibration.
describe('the semantic judge in the daily run', () => {
  const failing = async () => ({
    breaches: [
      {
        room: 'room-a',
        rule: 'semantic_answer_first' as const,
        detail: '2 of 5 judged replies failed answer_first: it opens on how it found it',
      },
    ],
    unjudged: 0,
  });

  it('planted: a failed test names the room and the test, observed, then warned, and an uncalibrated judge never reopens', async () => {
    const m = memory();
    const first = await run(m, 3, [], { judge: failing });
    expect(first.outcome.breaches.map((b) => [b.room, b.rule, b.stage])).toEqual([
      ['room-a', 'semantic_answer_first', 'observed'],
    ]);
    const second = await run(m, 4, [], { judge: failing });
    expect(second.outcome.breaches.map((b) => b.stage)).toEqual(['warned']);
    const third = await run(m, 5, [], { judge: failing });
    expect(third.outcome.breaches.map((b) => b.stage)).toEqual(['warned']);
    expect(third.reopened).toEqual([]);
    expect(m.rows.map((r) => r.stage)).toEqual(['observed', 'warned', 'warned']);
  });

  it('a calibrated judge reopens the owning issue on a repeat, and still only observes the first day', async () => {
    const m = memory();
    const deps = { judge: failing, mayReopen: async () => true };
    const first = await run(m, 3, [], deps);
    expect(first.outcome.breaches.map((b) => b.stage)).toEqual(['observed']);
    expect(first.reopened).toEqual([]);
    const second = await run(m, 4, [], deps);
    expect(second.outcome.breaches.map((b) => b.stage)).toEqual(['reopened']);
    expect(second.reopened).toEqual(['issue-a']);
  });

  it('says how many replies the judge could not read, and counts none of them as a pass', async () => {
    const m = memory();
    const { outcome } = await run(m, 3, [], {
      judge: async () => ({ breaches: [], unjudged: 3 }),
    });
    expect(outcome.unjudged).toBe(3);
    expect(outcome.breaches).toEqual([]);
  });
});
