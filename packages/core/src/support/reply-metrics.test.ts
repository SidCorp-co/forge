// @direct-test-of packages/core/src/support/reply-burst.ts
// @direct-test-of packages/core/src/support/reply-reuse.ts
// @direct-test-of packages/core/src/support/case-reuse-tool.ts
// @direct-test-of packages/core/src/support/reply-case-figures.ts
// ISS-1524 criterion 3: the daily review's reply metrics line, from counted rows alone.
import { describe, expect, it, vi } from 'vitest';

vi.mock('../db/client.js', () => ({ db: {} }));
vi.mock('../agent-sessions/index.js', () => ({ requestSessionSend: vi.fn() }));
vi.mock('../devices/index.js', () => ({ masterSilentSql: vi.fn() }));

const {
  barBreaches,
  breachLine,
  DECISION_PATTERN,
  decisionsIn,
  isFlowAnswer,
  ESCALATION_PATTERN,
  HEDGE_PATTERN,
  LEDGER_PATTERN,
  ledgerIn,
  maxInWindow,
  RECOMMENDATION_PATTERN,
  replyMetricsLine,
  replyMetricsOf,
  roomReplyMetricsOf,
} = await import('./reply-metrics.js');
const { dailyReviewBrief } = await import('../masters/daily-review.js');

const metrics = replyMetricsOf({
  messages: 4,
  replies: [
    { length: 100, screen: null },
    { length: 300, screen: { looks: ['box-1'] } },
    { length: 900, screen: { looks: [] } },
  ],
  verdicts: [{ failed: ['short', 'one_voice'] }, { failed: ['short'] }, { failed: [] }],
});

describe('the reply metrics line', () => {
  it('counts replies per message, reply length, findings by rule and looks before screen claims', () => {
    expect(metrics).toMatchObject({
      messages: 4,
      replies: 3,
      medianLength: 300,
      maxLength: 900,
      audited: 3,
      findingsByRule: { short: 2, one_voice: 1 },
      screenClaims: 2,
      looked: 1,
    });
    expect(replyMetricsLine(metrics)).toBe(
      '3 replies to 4 messages (0.75 replies per message); reply length median 300, longest 900 characters; audit findings by rule over 3 audited replies: short 2, one_voice 1; screen claims 2, 1 with a look taken before',
    );
  });

  it('says so when the window holds nothing, and never divides by no message', () => {
    expect(replyMetricsLine(replyMetricsOf({ messages: 0, replies: [], verdicts: [] }))).toBe(
      'no room message or reply in the window',
    );
    expect(
      replyMetricsLine(
        replyMetricsOf({ messages: 0, replies: [{ length: 5, screen: null }], verdicts: [] }),
      ),
    ).toContain('no message');
  });

  it('is carried in the daily review brief as one line, and absent where none was computed', () => {
    const args = {
      projectId: 'p-1',
      slug: 's',
      since: new Date('2026-11-01T01:00:00Z'),
      until: new Date('2026-11-02T01:00:00Z'),
      threads: [],
      sentryTargets: null,
    };
    const brief = dailyReviewBrief({ ...args, replyMetrics: replyMetricsLine(metrics) });
    expect(brief).toContain('Reply metrics (ISS-1524');
    expect(brief).toContain('0.75 replies per message');
    expect(dailyReviewBrief(args)).not.toContain('Reply metrics');
  });
});

// ISS-1534 (owner 2026-12-03, ruled 2026-12-04): per-room figures and the computational rules, from counted rows alone; length is a diagnostic.
const at = (min: number) => new Date(Date.UTC(2026, 11, 3, 6, min));
const row = (o: Partial<import('./reply-metrics.js').ReplyRow> = {}) => ({
  room: 'room-a',
  asker: 'u1',
  at: at(0),
  length: 200,
  images: 0,
  screen: false,
  flow: false,
  hedge: false,
  ledger: false,
  overBudget: false,
  correction: false,
  decisions: 0,
  recommendations: 0,
  escalation: false,
  place: false,
  ...o,
});

describe('per-room reply metrics and the computational rules (ISS-1534)', () => {
  it('counts a room’s length diagnostics (median, p90, share over 600), screen answers with a picture, hedges and ledger replies', () => {
    const lengths = [100, 120, 200, 250, 300, 350, 400, 500, 650, 1200];
    const [m] = roomReplyMetricsOf(
      lengths.map((length, i) =>
        row({
          length,
          at: at(i * 20),
          screen: i < 4,
          images: i === 0 ? 1 : 0,
          hedge: i === 2,
          ledger: i === 5,
        }),
      ),
    );
    expect(m).toMatchObject({
      room: 'room-a',
      replies: 10,
      medianLength: 325,
      p90Length: 650,
      overLong: 2,
      shareOverLong: 0.2,
      screenAnswers: 4,
      screenAnswersWithImage: 1,
      images: 1,
      hedged: 1,
      ledgered: 1,
      maxBurst: 1,
    });
  });

  it('counts replies per person in any fifteen minutes, and two people are two counts', () => {
    expect(maxInWindow([at(0), at(7), at(14)], 15)).toBe(3);
    expect(maxInWindow([at(0), at(7), at(16)], 15)).toBe(2);
    const [m] = roomReplyMetricsOf([
      row({ asker: 'u1', at: at(0) }),
      row({ asker: 'u2', at: at(1) }),
      row({ asker: 'u1', at: at(2) }),
      row({ asker: 'u2', at: at(3) }),
    ]);
    expect(m?.maxBurst).toBe(2);
    const [b] = roomReplyMetricsOf([0, 4, 9, 13, 22].map((min) => row({ at: at(min) })));
    expect(b?.maxBurst).toBe(4);
  });

  const breaches = (rows: ReturnType<typeof row>[]) => barBreaches(roomReplyMetricsOf(rows));
  const five = (o: Partial<ReturnType<typeof row>> = {}) =>
    [0, 20, 40, 60, 80].map((min) => row({ at: at(min), ...o }));

  it('names the room and the rule of each rule broken, and nothing for a room within them', () => {
    expect(breaches(five({ length: 250 }))).toEqual([]);
    expect(breaches(five({ ledger: true })).map((b) => b.rule)).toEqual(['ledger_text']);
    const burst = [0, 5, 10].map((min) => row({ room: 'room-b', at: at(min) }));
    expect(breaches(burst).map((b) => [b.room, b.rule])).toEqual([['room-b', 'burst']]);
    expect(breachLine(breaches(burst))).toBe(
      'room room-b, rule burst: 3 replies to one person in 15 minutes, the bar is 2',
    );
  });

  // owner 2026-12-04: the character count is the wrong measure. Red before the fix: a median of 400 and
  // a share over 600 of 100% each named a rule, so a long but compliant room read as a breach.
  it('length is no rule: a room of long, compliant replies breaks nothing, and the figures are still read', () => {
    const rooms = roomReplyMetricsOf(five({ length: 900 }));
    expect(rooms[0]).toMatchObject({
      medianLength: 900,
      p90Length: 900,
      overLong: 5,
      shareOverLong: 1,
    });
    expect(barBreaches(rooms)).toEqual([]);
    expect(
      replyMetricsLine(replyMetricsOf({ messages: 1, replies: [], verdicts: [], rooms })),
    ).toContain('reply rules over 1 user room(s): held; reply length, a diagnostic and no rule:');
  });

  it('matches the ledger and hedge phrases the 109 replies carried, and not a plain outcome', () => {
    const ledger = new RegExp(LEDGER_PATTERN, 'i');
    const hedge = new RegExp(HEDGE_PATTERN, 'i');
    for (const text of [
      'Theo bản ghi em đọc lúc này, bản in đã lên.', // i18n-allow: a recorded phrasing, planted
      'Em đã ghi nhận yêu cầu của anh.', // i18n-allow: a recorded phrasing, planted
      'Bản in khớp mẫu Word (0.14.0) sắp lên.', // i18n-allow: a recorded phrasing, planted
      'The release ledger lists v2.3.',
      'As of 06:13 the flag was off.',
    ]) {
      expect(ledger.test(text), text).toBe(true);
    }
    for (const text of [
      'Em chưa kiểm được màn hình này.', // i18n-allow: a recorded phrasing, planted
      'Em chưa xem ảnh anh gửi.', // i18n-allow: a recorded phrasing, planted
      'I have not checked it now.',
      'Em chưa tự kiểm được bản này, em không hứa ngày.', // i18n-allow: the SidCRM hedge, planted (ISS-1709)
      'It is not confirmed yet.',
    ]) {
      expect(hedge.test(text), text).toBe(true);
    }
    for (const text of [
      '@tungdd Bản in khớp mẫu Word sắp lên, lên xong em báo.', // i18n-allow: the owner’s approved rewrite
      'Cần anh chọn 2 điểm: 1. Dòng ngày 2. Độ đè dấu 45%', // i18n-allow: the owner’s approved rewrite
    ]) {
      expect(ledger.test(text), text).toBe(false);
      expect(hedge.test(text), text).toBe(false);
    }
  });

  // ISS-1535 (owner 2026-12-03, REQ-111): the posting half. Each planted red goes red naming its rule.
  describe('the posting bars (ISS-1535)', () => {
    it('planted red: a post over the thread budget is named over_budget, and a room within it is not', () => {
      expect(breaches(five({ overBudget: true }).slice(0, 1)).map((b) => [b.room, b.rule])).toEqual(
        [['room-a', 'over_budget']],
      );
      expect(breaches(five())).toEqual([]);
      expect(breachLine(breaches([row({ overBudget: true })]))).toBe(
        "room room-a, rule over_budget: 1 of 1 posts came inside 15 minutes of the agent's last post in the thread with nothing written by the person between, the bar is none",
      );
    });

    it('planted red: a correction posted as a new post is named correction_post and points at support.edit', () => {
      const [b] = breaches([row({ correction: true })]);
      expect([b?.room, b?.rule]).toEqual(['room-a', 'correction_post']);
      expect(b?.detail).toContain('support.edit');
    });

    it('planted red: an ask of four decisions is named ask_decisions, and three are within the bar', () => {
      const asks = 'Which day? Which size? Which colour? Which paper?';
      expect(decisionsIn(asks)).toBe(4);
      expect(
        breaches([row({ decisions: decisionsIn(asks), recommendations: 4 })]).map((b) => b.rule),
      ).toEqual(['ask_decisions']);
      expect(decisionsIn('Which day? Which size? Which colour?')).toBe(3);
      expect(breaches([row({ decisions: 3, recommendations: 3 })])).toEqual([]);
    });

    it('counts a question mark that ends a sentence or line, never one inside an address', () => {
      const re = new RegExp(DECISION_PATTERN, 'g');
      expect('https://shop.example/items?id=4 is the page'.match(re)).toBeNull();
      expect(decisionsIn('Ok?\nAnd this?')).toBe(2);
    });

    it('planted red: a master’s post in a room the users read is named coordination_post by its room, even with no reply', () => {
      const rooms = roomReplyMetricsOf([], new Map([['room-z', 2]]));
      expect(rooms).toMatchObject([{ room: 'room-z', replies: 0, coordinationPosts: 2 }]);
      expect(barBreaches(rooms).map((b) => [b.room, b.rule])).toEqual([
        ['room-z', 'coordination_post'],
      ]);
    });
  });

  describe('the recommendation and escalation rules (ISS-1534)', () => {
    it('counts the recommendation marks and the escalation phrases with the patterns the database uses', () => {
      const rec = new RegExp(RECOMMENDATION_PATTERN, 'gi');
      expect('1. Today 2. Tomorrow, I recommend **tomorrow**'.match(rec)).toHaveLength(2);
      expect('1. Today 2. Tomorrow'.match(rec)).toBeNull();
      const esc = new RegExp(ESCALATION_PATTERN, 'i');
      for (const text of [
        'I escalated this to the team.',
        'Em đã chuyển lên team rồi.', // i18n-allow: a recorded phrasing, planted
        'I handed it over to the master.',
      ]) {
        expect(esc.test(text), text).toBe(true);
      }
      expect(esc.test('Your order is placed again.')).toBe(false);
    });

    it('planted red: a decision with no recommendation is named ask_recommendation, and one with it is not', () => {
      expect(
        breaches([row({ decisions: 2, recommendations: 1 })]).map((b) => [b.room, b.rule]),
      ).toEqual([['room-a', 'ask_recommendation']]);
      expect(breaches([row({ decisions: 2, recommendations: 2 })])).toEqual([]);
      expect(breaches([row({ decisions: 0, recommendations: 0 })])).toEqual([]);
    });

    it('planted red: an escalation told in a users’ room is named escalation_post', () => {
      expect(breaches([row({ escalation: true })]).map((b) => [b.room, b.rule])).toEqual([
        ['room-a', 'escalation_post'],
      ]);
    });
  });

  it('adds the bars to the daily line only where rooms were counted, naming a breach by room and rule', () => {
    const base = { messages: 1, replies: [], verdicts: [] };
    expect(replyMetricsLine(replyMetricsOf(base))).not.toContain('reply rules');
    const held = roomReplyMetricsOf(five({ length: 100 }));
    expect(replyMetricsLine(replyMetricsOf({ ...base, rooms: held }))).toContain(
      'reply rules over 1 user room(s): held',
    );
    const broken = roomReplyMetricsOf(five({ ledger: true }));
    expect(replyMetricsLine(replyMetricsOf({ ...base, rooms: broken }))).toContain(
      'room room-a, rule ledger_text',
    );
  });
});

describe('a place nobody in a room can open (ISS-1567)', () => {
  const rules = (o: Partial<ReturnType<typeof row>>) =>
    barBreaches(roomReplyMetricsOf([row(o)])).map((b) => [b.room, b.rule]);

  it('planted red: a post naming a box path, a file link or a localhost link is named unreachable_place', () => {
    expect(rules({ place: true })).toEqual([['room-a', 'unreachable_place']]);
    expect(rules({ place: false })).toEqual([]);
  });

  // ISS-1534 (REQ-117 watch, 2026-12-08): the sidpeak room asked which version runs four times and was told
  // four times; the count read four ledger replies and a burst of three. Planted both ways.
  it('a version answered to a question about versions is no ledger text; one volunteered is, and the ledger words are whoever asked', () => {
    const asked = 'version người dùng đang dùng là version mấy'; // i18n-allow: the person's recorded question
    expect(ledgerIn('Đang chạy 0.68.0.', asked)).toBe(false); // i18n-allow: planted answer
    expect(ledgerIn('Bản in khớp mẫu Word (0.14.0) sắp lên.', 'Bản in bao giờ xong?')).toBe(true); // i18n-allow: planted volunteered version
    expect(ledgerIn('Đang chạy 0.68.0.', null)).toBe(true); // i18n-allow: planted, no question known
    expect(ledgerIn('Theo bản ghi em đọc lúc này, đang chạy 0.68.0.', asked)).toBe(true); // i18n-allow: planted ledger words
  });

  it('a burst is replies to one message: four questions answered four times stay green, three replies to one message stay red', () => {
    const breaches = (rows: ReturnType<typeof row>[]) => barBreaches(roomReplyMetricsOf(rows));
    const four = [0, 3, 6, 9].map((min) => row({ at: at(min), question: `q${min}` }));
    expect(breaches(four)).toEqual([]);
    const three = [0, 3, 6].map((min) => row({ at: at(min), question: 'q1' }));
    expect(breaches(three).map((b) => b.rule)).toEqual(['burst', 'post_per_message']);
  });
});

describe('flow answers and posts to one message (ISS-1534, ISS-1535)', () => {
  it('tells a flow answer by its numbered steps and counts the pictures it carried (ISS-1534)', () => {
    const walk = 'Open Mapping.\n1. Pick the field\n2. Press Save\n3. Check it again';
    expect(isFlowAnswer(walk)).toBe(true);
    expect(isFlowAnswer('Done.\n1. Pick A\n2. Pick B')).toBe(false);
    expect(isFlowAnswer('Price 1. 2. 3. is no step list')).toBe(false);
    const [m] = roomReplyMetricsOf([
      row({ flow: isFlowAnswer(walk), images: 1, at: at(0) }),
      row({ flow: isFlowAnswer(walk), images: 0, at: at(30) }),
      row({ flow: false, images: 1, at: at(60) }),
    ]);
    expect(m).toMatchObject({ flowAnswers: 2, flowAnswersWithImage: 1, images: 2 });
  });

  it('two posts to one message break post_per_message however far apart; two messages answered once each stay green (ISS-1535)', () => {
    const breaches = (rows: ReturnType<typeof row>[]) => barBreaches(roomReplyMetricsOf(rows));
    const twice = [row({ question: 'm1', at: at(0) }), row({ question: 'm1', at: at(300) })];
    expect(breaches(twice).map((b) => b.rule)).toEqual(['post_per_message']);
    const once = [row({ question: 'm1', at: at(0) }), row({ question: 'm2', at: at(300) })];
    expect(breaches(once)).toEqual([]);
  });

  it('counts the settled records handed into each room (ISS-1717), a room with only reuse included, and names no breach for it', () => {
    const rooms = roomReplyMetricsOf([], new Map(), new Map(), undefined, new Map([['room-r', 3]]));
    expect(rooms).toMatchObject([{ room: 'room-r', replies: 0, reuseHits: 3 }]);
    expect(barBreaches(rooms)).toEqual([]);
  });
});

describe('the case figures and internal progress posts (ISS-1535 c5)', () => {
  const turns = new Map([['room-a', { turns: 5, internalTurns: 3, internalPostingTurns: 1 }]]);
  const figures = (rows: ReturnType<typeof row>[], reuse = new Map<string, number>()) =>
    roomReplyMetricsOf(rows, new Map(), new Map(), undefined, reuse, turns);

  it('planted red: a post no new message of the person started that only says waiting is named internal_progress_post', () => {
    const rooms = figures([row({ internal: true, waiting: true, thread: 't1' })]);
    expect(barBreaches(rooms).map((b) => [b.room, b.rule])).toEqual([
      ['room-a', 'internal_progress_post'],
    ]);
    expect(barBreaches(figures([row({ internal: true, hedge: true })])).map((b) => b.rule)).toEqual(
      ['internal_progress_post'],
    );
  });

  it('names no rule for a case outcome an internal event started, nor for a waiting phrase answering the person', () => {
    expect(barBreaches(figures([row({ internal: true }), row({ waiting: true })]))).toEqual([]);
  });

  it('counts turns internal events started against those that posted, investigations per outcome post, the hedge or waiting share and reuse per case', () => {
    const [m] = figures(
      [
        row({ thread: 't1', investigations: 3 }),
        row({ thread: 't1', investigations: 0, waiting: true }),
        row({ thread: 't2', investigations: 2, decisions: 1, recommendations: 1 }),
        row({ thread: 't2', investigations: null }),
      ],
      new Map([['room-a', 3]]),
    );
    expect(m).toMatchObject({
      turns: 5,
      internalTurns: 3,
      internalPostingTurns: 1,
      outcomePosts: 2,
      toolCallsPerOutcomePost: 1.5,
      waiting: 1,
      hedgeShare: 0.25,
      cases: 2,
      reuseHitsPerCase: 1.5,
    });
    expect(
      replyMetricsLine(
        replyMetricsOf({ messages: 1, replies: [], verdicts: [], rooms: [m as never] }),
      ),
    ).toContain(
      'room-a: 1 of 3 turns internal events started posted (of 5), 1.5 investigations per outcome post',
    );
  });

  it('matches the waiting and not-known phrases in both languages, and not an answer', async () => {
    const { WAITING_PATTERN } = await import('./reply-case-figures.js');
    const re = new RegExp(WAITING_PATTERN, 'i');
    for (const s of [
      'M\u00ecnh \u0111ang ch\u1edd b\u00ean k\u1ef9 thu\u1eadt.',
      'Hi\u1ec7n ch\u01b0a r\u00f5 nguy\u00ean nh\u00e2n.',
      'Still waiting for the build.',
      "I don't know yet.",
    ])
      expect(s, s).toMatch(re);
    expect(
      'C\u1ed9t size \u0111\u00e3 c\u00f3 l\u1ea1i, b\u1ea1n ch\u1ea1y l\u1ea1i nh\u00e9.',
    ).not.toMatch(re);
  });
});
