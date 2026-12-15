// @direct-test-of packages/core/src/support/room-voice.ts
// @direct-test-of packages/core/src/support/case-cards.ts
// @direct-test-of packages/core/src/support/master-tell.ts
// @direct-test-of packages/core/src/support/reply-audit/judge.ts
// @direct-test-of packages/core/src/support/reply-audit/audit.ts
// @direct-test-of packages/core/src/guides/dispatch-guide.ts
// ISS-1523 (owner 2026-12-02, Forge-Communicate, AdminHub): each message got two replies, the room
// turn's and a second one carrying a master's facts in the master's words, and the master handed the
// owner a path on its box. The room agent is taught, where a master's answer lands on a message it
// already answered, to say only what changed or stay silent; a master is taught its answer is facts
// for the agent. Each sentence is held here; the audit names a second answer, never refuses it.

import { describe, expect, it } from 'vitest';
import { DISPATCH_GUIDE } from '../guides/dispatch-guide.js';
import { ROOM_AGENT_GUIDE } from '../guides/room-agent-guide.js';
import { actCard } from './act-cards.js';
import { masterToldNote } from './master-tell.js';
import { type AuditedReply, codeFindings, judgeReply } from './reply-audit/judge.js';
import { ALREADY_ANSWERED, OPENABLE_IN_CHAT } from './room-voice.js';
import { type JudgeModel, judgeFollowUpNews } from './semantic-judge.js';

const flat = (s: string): string => s.split(/\s+/).join(' ');

describe('a message already answered stays answered when a master’s facts land (ISS-1523)', () => {
  it('the turn note of a master’s facts carries the one sentence, and the openable-in-chat rule', () => {
    for (const note of [masterToldNote('facts')]) {
      expect(note).toContain(ALREADY_ANSWERED);
      expect(note).toContain(OPENABLE_IN_CHAT);
    }
    expect(ALREADY_ANSWERED).toContain('facts for you, never a second answer');
    expect(ALREADY_ANSWERED).toContain('never your earlier reply again or a contradiction of it');
    expect(OPENABLE_IN_CHAT).toContain('never a file path or a link to a file on a box');
  });

  it('the room agent guide says what is handed is facts, never a second answer, and never a path on a box', () => {
    const g = flat(ROOM_AGENT_GUIDE.body);
    expect(g).toContain(
      'is facts for you, never words for the room and never a second answer to a message you already answered',
    );
    expect(g).toContain('never a file path or a link to a file on a box');
  });

  it('the case card says a message already answered gets only what changed, or silence', () => {
    expect(actCard('case_read').practice.join(' ')).toContain(
      'an answered message gets only what changed, or silence',
    );
  });

  it('the dispatch guide says a master’s answer in the case is facts for the agent, with no path on its box, and the agent says only what changed', () => {
    const g = flat(DISPATCH_GUIDE.body);
    expect(g).toContain('Your answer is facts for the agent, not words for the room');
    expect(g).toContain('never a file path on this box to show them');
    expect(g).toContain('or, where it already answered, only what changed');
  });
});

describe('a second answer to a message already answered is named in the audit, never refused (ISS-1523)', () => {
  const reads = { thisTurn: false, earlierAt: null, looked: false, handedOn: false };
  const reply = (r: object): AuditedReply =>
    ({
      text: 'Done.',
      roomKind: 'support',
      apiHosts: [],
      reads: { ...reads, ...r },
    }) as AuditedReply;

  it('names it under one_voice where a master’s answer landed after the agent had replied, and the judge read the post as a repeat', () => {
    const found = codeFindings(
      reply({ masterAnswered: true, answeredBefore: true, followUp: 'repeat' }),
    );
    expect(found.filter((f) => f.line === 'one_voice')).toEqual([
      {
        line: 'one_voice',
        why: expect.stringContaining('posts again on a message it already answered'),
        by: 'code',
      },
    ]);
  });

  it('names nothing for a first answer', () => {
    expect(codeFindings(reply({ masterAnswered: true, answeredBefore: false }))).toEqual([]);
  });

  // ISS-1713, ISS-1717: a second reply on an answered message is named whoever reached the thread, a master or not
  it('names a second reply on an answered message in a turn no master’s answer opened', () => {
    expect(
      codeFindings(reply({ masterAnswered: false, answeredBefore: true, followUp: 'repeat' })).map(
        (f) => f.line,
      ),
    ).toEqual(['one_voice']);
  });

  // ISS-1819: whether a follow-up is news is the semantic judge's reading against the earlier replies;
  // code alone never names a second answer, and a reading that could not be made names none
  it.each(['news', 'unread', undefined] as const)(
    'names no one_voice from code where the reading is %s',
    (followUp) => {
      const r = reply({ answeredBefore: true, ...(followUp ? { followUp } : {}) });
      expect(codeFindings(r).filter((f) => f.line === 'one_voice')).toEqual([]);
    },
  );

  // Only REAL_12_12 and REAL_12_13 are word for word from thread QkangQB4pJn56i6Hv. The 12-11 rows are
  // invented shapes of a status post, a block and a slipped promise: the 12-11, 14:44 and 20:43 posts
  // cannot be read. The short done-markers and the greeting repeats are written here.
  const SHAPE_12_11 =
    '@tungdd Bàn làm việc đợt đầu đang làm; em đã giao cho đội, đang chờ bản build xong rồi mới kiểm màn hình.'; // i18n-allow: a status post of the shape of 12-11, invented
  const REAL_12_12 =
    '@tungdd Bàn làm việc đợt đầu đã lên, kèm sửa lỗi cột Người thực hiện bị cắt ở màn 1440.\n- Đã kiểm: màn hình được mở thử trên bản thử, không phải em tự mở.\n- Chưa kiểm: em chưa tự mở được bản anh đang dùng; đang xin mở, xong em kiểm lại.\n- Tiếp theo: đợt hai (Hiển thị, sửa nhanh).'; // i18n-allow: a real post
  const REAL_12_13 =
    '@tungdd Bàn làm việc đợt hai đã lên: nút Hiển thị (gom nhóm, thứ tự, mật độ) và sửa nhanh trên dòng.\n- Đã kiểm: phần dữ liệu phía sau.\n- Chưa kiểm: màn hình, cả bản thử lẫn bản anh đang dùng; em kiểm xong sẽ báo.\n- Tiếp theo: khung chi tiết nhãn trên giá trị và thao tác hàng loạt.'; // i18n-allow: a real post
  const SHAPE_BLOCK_12_11 =
    '@tungdd Phần sửa đang bị chặn vì bên thanh toán chưa cấp quyền; em sẽ báo anh khi họ trả lời.'; // i18n-allow: a block post of the shape of 12-11, invented
  const SHAPE_SLIP_12_11 = '@tungdd Hạn hôm nay lùi sang ngày mai vì bản build đầu bị trả lại.'; // i18n-allow: a slipped promise of the shape of 12-11, invented
  const GREETED = 'Chào anh, em vẫn đang chờ.'; // i18n-allow: a Vietnamese greeting repeat
  const WAITING = 'I am waiting on the payment provider to answer; I will tell you when it moves.';

  // each post as the semantic judge should read it against what the thread already held
  const READ: ReadonlyArray<readonly [post: string, earlier: string[], news: boolean]> = [
    [SHAPE_12_11, ['Em đã nhận yêu cầu.'], true], // i18n-allow: a Vietnamese post, invented
    [SHAPE_BLOCK_12_11, [SHAPE_12_11], true],
    [SHAPE_SLIP_12_11, [SHAPE_12_11, SHAPE_BLOCK_12_11], true],
    [REAL_12_12, [SHAPE_12_11, SHAPE_BLOCK_12_11, SHAPE_SLIP_12_11], true],
    [REAL_12_13, [REAL_12_12], true],
    ['Fixed now.', [WAITING], true],
    ['Done, it is live now.', [WAITING], true],
    ['Blocked on the provider.', ['I have passed it to the team.'], true],
    ['Đã xong ạ.', ['Em đang xử lý, xong em báo anh.'], true], // i18n-allow: a short done-marker
    ['Đã lên bản mới rồi ạ.', ['Bản mới chưa lên, em đang chờ.'], true], // i18n-allow: a short done-marker
    ['Hi Tung, just checking in: still waiting on the payment provider.', [WAITING], false],
    [
      'Chào anh Tùng, em vẫn đang chờ bên thanh toán trả lời ạ.', // i18n-allow: a Vietnamese post, invented
      [SHAPE_12_11, SHAPE_BLOCK_12_11],
      false,
    ], // i18n-allow: a greeting repeat
    [
      '@tungdd Phần sửa vẫn đang bị chặn vì bên thanh toán chưa cấp quyền, em sẽ báo khi họ trả lời ạ.', // i18n-allow: a Vietnamese post, invented
      [SHAPE_BLOCK_12_11],
      false,
    ], // i18n-allow: the block said again
  ];

  /**
   * A stand-in for the judge's model: it returns the answer written in each `READ` row, so it proves the
   * plumbing only (what a reading of news or of a repeat does to the findings, and what happens where
   * none is made), never that a model reads these posts so. The prompt test below holds what the judge
   * is asked.
   */
  const briefs: { system: string; user: string }[] = [];
  const judgeModel: JudgeModel = async (req) => {
    briefs.push(req);
    const post = req.user.split('The later post:\n')[1] ?? '';
    const row = READ.find(([p]) => p === post);
    return row
      ? { ok: true, text: JSON.stringify({ news: row[2], reason: 'x' }), model: 'stand-in' }
      : { ok: false, why: 'no such post' };
  };
  const audited = async (post: string, earlier: string[], model: JudgeModel = judgeModel) =>
    codeFindings(
      reply({
        answeredBefore: true,
        followUp: await judgeFollowUpNews(post, earlier, model),
        text: post,
      }),
    )
      .filter((f) => f.line === 'one_voice')
      .map((f) => f.line);

  it.each(READ.filter(([, , news]) => news))(
    'names no one_voice for a follow-up the judge reads as news: %s',
    async (post, earlier) => {
      expect(await audited(post, earlier)).toEqual([]);
    },
  );

  it.each(READ.filter(([, , news]) => !news))(
    'names one_voice for a follow-up the judge reads as a repeat: %s',
    async (post, earlier) => {
      expect(await audited(post, earlier)).toEqual(['one_voice']);
    },
  );

  it('hands the judge the earlier replies and the post, and asks for news against them', async () => {
    briefs.length = 0;
    await audited('Fixed now.', [WAITING]);
    expect(briefs[0]?.user).toContain(`1. ${WAITING}`);
    expect(briefs[0]?.user).toContain('The later post:\nFixed now.');
    expect(briefs[0]?.system).toContain('carry news');
  });

  it('composes the question for an answered thread: the earlier answers, the post, and new fact against repeat', async () => {
    briefs.length = 0;
    await judgeFollowUpNews('Fixed now.', [WAITING, 'Second earlier answer.'], judgeModel);
    const { system, user } = briefs[0] ?? { system: '', user: '' };
    expect(user).toBe(
      `The earlier replies:\n1. ${WAITING}\n2. Second earlier answer.\n\nThe later post:\nFixed now.`,
    );
    expect(system).toContain('does the later post carry news?');
    expect(system).toContain(
      'a fact, state, result, block or slipped promise that the earlier replies did not say',
    );
    expect(system).toContain('REPEAT when it only says again what the earlier replies said');
    expect(system).toContain('{"news":true|false');
  });

  it('names the check as unchecked where no reading was made, and not where one was', () => {
    const judged = (followUp?: 'news' | 'repeat' | 'unread') =>
      judgeReply(reply({ answeredBefore: true, ...(followUp ? { followUp } : {}) }), []);
    for (const none of ['unread', undefined] as const) {
      expect(judged(none)).toMatchObject({ verdict: 'pass', unchecked: [{ line: 'one_voice' }] });
    }
    expect(judged('news').unchecked).toEqual([]);
    expect(judged('repeat')).toMatchObject({ verdict: 'fail', unchecked: [] });
    expect(judgeReply(reply({ answeredBefore: false }), []).unchecked).toEqual([]);
  });

  it('names nothing where the judge could not be read: a down model, or an answer with no verdict', async () => {
    expect(
      await audited(GREETED, [WAITING], async () => ({
        // i18n-allow: a Vietnamese post, invented
        ok: false,
        why: 'down',
      })),
    ).toEqual([]);
    expect(
      await audited(GREETED, [WAITING], async () => ({
        // i18n-allow: a Vietnamese post, invented
        ok: true,
        text: 'maybe',
        model: 'm',
      })),
    ).toEqual([]);
    expect(
      await judgeFollowUpNews('x', [WAITING], async () => ({
        ok: true,
        text: '{"news":"yes"}',
        model: 'm',
      })),
    ).toBe('unread');
  });
});

// ISS-1814 (FB-1113): a later message of a member used to close the audit's window, so a reply that
// restated the earlier answer on it read as a first answer. The earlier replies now stay, and what
// people wrote after them goes to the judge with them.
describe('a reply restating an answer after a later message is held back, one with a new fact is not (ISS-1814)', () => {
  const ANSWER = 'Your refund was sent on Monday and reaches the bank in three days.';
  const THANKS = 'ok thanks';
  const RESTATED = 'Hi, your refund went out on Monday and will reach the bank within three days.';
  const NEW_FACT =
    'The bank returned the refund today, so I am sending it again to the other card.';
  const reads = { thisTurn: false, earlierAt: null, looked: false, handedOn: false };

  /** A stand-in judge: reads the post as a repeat unless it is the one that carries the new fact. */
  const briefs: { system: string; user: string }[] = [];
  const model: JudgeModel = async (req) => {
    briefs.push(req);
    const post = req.user.split('The later post:\n')[1] ?? '';
    return { ok: true, text: JSON.stringify({ news: post === NEW_FACT, reason: 'x' }), model: 'm' };
  };
  const audited = async (post: string) => {
    const followUp = await judgeFollowUpNews(post, [ANSWER], model, [THANKS]);
    return codeFindings({
      text: post,
      roomKind: 'support',
      apiHosts: [],
      reads: { ...reads, answeredBefore: true, followUp },
    } as AuditedReply)
      .filter((f) => f.line === 'one_voice')
      .map((f) => f.line);
  };

  it('names one_voice for the restated answer after a message that asked nothing new', async () => {
    expect(await audited(RESTATED)).toEqual(['one_voice']);
  });

  it('lets a post with a new fact through after the same message', async () => {
    expect(await audited(NEW_FACT)).toEqual([]);
  });

  it('hands the judge what people wrote after the earlier replies, and tells it a restatement there is a repeat', async () => {
    briefs.length = 0;
    await audited(RESTATED);
    expect(briefs[0]?.user).toBe(
      `The earlier replies:\n1. ${ANSWER}\n\nWhat people wrote after those replies:\n1. ${THANKS}\n\nThe later post:\n${RESTATED}`,
    );
    expect(briefs[0]?.system).toContain(
      'restates an earlier answer after a message that asked nothing new',
    );
    expect(briefs[0]?.system).toContain(
      'answers something they asked that the earlier replies did not answer carries news',
    );
  });

  it('keeps the earlier question for a thread no one wrote in after the replies', async () => {
    briefs.length = 0;
    await judgeFollowUpNews('x', [ANSWER], model);
    expect(briefs[0]?.user).not.toContain('What people wrote');
  });
});
