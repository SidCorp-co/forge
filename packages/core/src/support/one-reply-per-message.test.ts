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
import { type AuditedReply, codeFindings } from './reply-audit/judge.js';
import { ALREADY_ANSWERED, OPENABLE_IN_CHAT } from './room-voice.js';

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

  it('names it under one_voice where a master’s answer landed after the agent had replied', () => {
    const found = codeFindings(reply({ masterAnswered: true, answeredBefore: true }));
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
      codeFindings(reply({ masterAnswered: false, answeredBefore: true })).map((f) => f.line),
    ).toEqual(['one_voice']);
  });

  // ISS-1819: news is read against what the agent already told the thread, never from a word list
  const BLOCKED_BEFORE =
    'Mình đã chuyển yêu cầu sang đội kỹ thuật, hiện đang chờ bên cung cấp thanh toán phản hồi.'; // i18n-allow: a Vietnamese answer
  const asFollowUp = (text: string, earlier: string[]) => ({
    ...reply({ answeredBefore: true, earlierReplies: earlier }),
    text,
  });
  const voice = (r: AuditedReply) => codeFindings(r).filter((f) => f.line === 'one_voice');

  // the posts of thread QkangQB4pJn56i6Hv (sid-growth SidCRM room) the audit failed on 2026-12-12 and 12-13
  const REAL_12_12 =
    '@tungdd Bàn làm việc đợt đầu đã lên, kèm sửa lỗi cột Người thực hiện bị cắt ở màn 1440.\n- Đã kiểm: màn hình được mở thử trên bản thử, không phải em tự mở.\n- Chưa kiểm: em chưa tự mở được bản anh đang dùng; đang xin mở, xong em kiểm lại.\n- Tiếp theo: đợt hai (Hiển thị, sửa nhanh).'; // i18n-allow: a real post
  const REAL_12_13 =
    '@tungdd Bàn làm việc đợt hai đã lên: nút Hiển thị (gom nhóm, thứ tự, mật độ) và sửa nhanh trên dòng.\n- Đã kiểm: phần dữ liệu phía sau.\n- Chưa kiểm: màn hình, cả bản thử lẫn bản anh đang dùng; em kiểm xong sẽ báo.\n- Tiếp theo: khung chi tiết nhãn trên giá trị và thao tác hàng loạt.'; // i18n-allow: a real post
  const REAL_12_14 =
    '@tungdd Chưa xong: đã phát hành 2 trên 6 đợt của Bàn làm việc.\n- Đã lên: khung trang, tab, Lọc hai cột, dòng danh sách; nút Hiển thị và sửa nhanh trên dòng.\n- Chưa làm: thao tác hàng loạt, khung chi tiết nhãn trên giá trị, Bảng và Lịch, Bảng tính và Dòng thời gian.\n- Đợt hai chưa được kiểm trên màn hình; em kiểm xong sẽ báo.'; // i18n-allow: a real post

  it('names no one_voice for the real follow-ups that reported a round shipped or the work not done', () => {
    expect(voice(asFollowUp(REAL_12_13, [REAL_12_12]))).toEqual([]);
    expect(voice(asFollowUp(REAL_12_14, [REAL_12_12, REAL_12_13]))).toEqual([]);
  });

  it('still names the real post said again, or again in other words', () => {
    expect(voice(asFollowUp(REAL_12_13, [REAL_12_13])).map((f) => f.line)).toEqual(['one_voice']);
    expect(
      voice(
        asFollowUp(
          '@tungdd Đợt hai đã lên: nút Hiển thị (gom nhóm, thứ tự, mật độ) và sửa nhanh trên dòng. Chưa kiểm màn hình, em kiểm xong sẽ báo.', // i18n-allow: a real post reworded
          [REAL_12_13],
        ),
      ).map((f) => f.line),
    ).toEqual(['one_voice']);
  });

  it.each([
    // a state change, a block, a slipped promise, worded outside any list
    [
      'Phần chỉnh sửa lùi sang tuần sau vì bên thanh toán đổi hạn chót.', // i18n-allow: the slipped promise of 12-12, Vietnamese
      [BLOCKED_BEFORE],
    ],
    [
      'Bản sửa đã được triển khai lên hệ thống, bạn thử lại giúp mình nhé.', // i18n-allow: the state change of 12-13, Vietnamese
      [BLOCKED_BEFORE],
    ],
    [
      'The export now runs on the new queue; the nightly job picks it up at 02:00.',
      ['Your export is queued behind the old job.'],
    ],
    [
      'The fix I promised for today moved to Thursday, the vendor rejected the first build.',
      ['I will have the fix ready today.'],
    ],
  ])(
    'names no one_voice for a follow-up that says what the earlier answer did not: %s',
    (text, earlier) => {
      expect(voice(asFollowUp(text, earlier))).toEqual([]);
    },
  );

  it.each([
    // a pure repeat of a block, in the words a list once treated as news
    [
      'Still waiting on the payment provider.',
      ['Blocked: waiting on the payment provider to answer.'],
    ],
    [
      'Mình vẫn đang chờ bên cung cấp thanh toán phản hồi, bước tiếp theo là chờ.', // i18n-allow: a Vietnamese repeat
      [BLOCKED_BEFORE],
    ],
    ['I will have it by tomorrow.', ['I will have it ready by tomorrow.']],
    ['Your invoice was sent to your email.', ['Your invoice was sent to your email.']],
  ])('still names a pure repeat of the earlier answer: %s', (text, earlier) => {
    expect(voice(asFollowUp(text, earlier)).map((f) => f.line)).toEqual(['one_voice']);
  });

  it('names a reply with no earlier answer to compare against, never guesses it is news', () => {
    expect(
      voice({ ...reply({ answeredBefore: true }), text: 'The fix is now live.' }),
    ).toHaveLength(1);
  });
});
