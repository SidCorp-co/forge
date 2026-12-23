// @direct-test-of packages/core/drizzle/migrations/0767_every_guide_is_a_platform_teaching_text_and_the_long_ones_are_pages.sql
// @direct-test-of packages/core/src/support/reply-audit/judge.ts
// @direct-test-of packages/core/src/support/reply-audit/code-lines.ts
// @direct-test-of packages/core/src/support/semantic-judge.ts
// ISS-1815 (FB-1114), ISS-1803, ISS-1798 (FB-1096, L-344), ISS-1795 (FB-1093), ISS-1811 (FB-1109, REQ-103):
// the room reply step stated inference as fact, walked an owner through another system's screens,
// called a release current from a download read, and gave clicks it had not seen. L-78: the fix is the
// text the step reads and the audit's reading, in Forge, never a check in a client project. Each case
// is a paraphrase of one audited reply; the test goes red on the text and audit served before.

import { describe, expect, it } from 'vitest';
import { guideAsRead, guideWithCards } from '../../tests/helpers/room-agent-guide.fixture.js';
import { provideDoorCatalog } from '../lib/door-catalog.js';
import { servedDoorCatalog } from '../mcp/door-catalog.js';
import { type AuditedReply, codeFindings } from './reply-audit/judge.js';
import { INFERENCE_JUDGE_SYSTEM, type JudgeModel, judgeInferenceAsFact } from './semantic-judge.js';

provideDoorCatalog({ doorCatalog: servedDoorCatalog, doorCalls: async () => new Map() });
const guide = guideAsRead('room-agent');
const prose = (guide ? guideWithCards(guide) : '').split(/\s+/).join(' ');
const reads = { thisTurn: true, earlierAt: null, looked: true, handedOn: true };

describe('the guide separates what was verified from what was inferred (ISS-1815, ISS-1803)', () => {
  it('words an approximate count, a cause from timing and a sample as inference', () => {
    for (const taught of [
      'read the current thread and the authoritative records that apply',
      'a decision you cite keeps the scope and the conditions it was recorded with',
      'an approximate or sampled count is "about N, not counted exactly"',
      'a cause read from timing or from two things happening together is "likely X, it fits the timing, not confirmed"',
      'what a sample showed is never said of the whole set',
      '"Confirmed", "the cause is", "all" and an exact number are for verified claims alone',
      "never a secret, a credential or another project's internals",
    ]) {
      expect(prose, taught).toContain(taught);
    }
  });
});

describe('a reply stating an inference as confirmed fact is named accurate by the audit (ISS-1815)', () => {
  // the three FB-1114 shapes: an approximate scan count, a cause from timing, a sample for the set
  const SHAPES = [
    'Confirmed: 1,200 scans were lost last night.',
    'The cause is the 2am deploy, since the errors started right after it.',
    'All 40 sites have the wrong mapping; I checked three of them.',
  ];
  const HEDGED = [
    'About 1,200 scans were lost, not counted exactly.',
    'It is likely the 2am deploy, it fits the timing, not confirmed.',
    'The three sites I read have the wrong mapping; the other 37 are not read.',
  ];
  const model: JudgeModel = async (req) => {
    const post = req.user.split('The post:\n')[1] ?? '';
    return {
      ok: true,
      text: JSON.stringify({ inferredAsFact: SHAPES.includes(post), reason: 'x' }),
      model: 'm',
    };
  };
  const audited = async (text: string) => {
    const inference = await judgeInferenceAsFact(text, model);
    return codeFindings({
      text,
      roomKind: 'support',
      apiHosts: [],
      reads: { ...reads, inference },
    } as AuditedReply).map((f) => f.line);
  };

  it.each(SHAPES)('holds back %s', async (shape) => {
    expect(await audited(shape)).toEqual(['accurate']);
  });
  it.each(HEDGED)('lets %s through', async (text) => {
    expect(await audited(text)).toEqual([]);
  });
  it('names the three shapes to the judge and reads no guess where it cannot read', async () => {
    for (const w of ['approximate', 'timing', 'whole set'])
      expect(INFERENCE_JUDGE_SYSTEM).toContain(w);
    const none: JudgeModel = async () => ({ ok: false, why: 'down' });
    expect(await judgeInferenceAsFact('x', none)).toBe('unread');
  });
});

describe('an owner-only step in an outside system is told as the outcome, never click steps (ISS-1798)', () => {
  // the three FB-1096 audited replies, paraphrased; a room of a product's users, no Forge named
  const STEPS = [
    'On GitHub go to Settings, open the App and click Accept new permissions.',
    'Open the GitHub installation page again and click the Accept button.',
    'Here are the steps on GitHub: open the installation page, then press the Review request button.',
  ];
  const OUTCOME =
    'The App needs the new permission accepted on the GitHub organization, which only its owner can do.';
  const lines = (text: string) =>
    codeFindings({ text, roomKind: 'support', apiHosts: [], reads } as AuditedReply)
      .filter((f) => f.line === 'no_ui_directions')
      .map((f) => f.line);

  it.each(STEPS)('holds back %s', (text) => {
    expect(lines(text)).toEqual(['no_ui_directions']);
  });
  it('lets the outcome and who can do it through', () => {
    expect(lines(OUTCOME)).toEqual([]);
  });
  it('is taught in the guide', () => {
    expect(prose).toContain('is told as the outcome needed and who can do it, in one line');
    expect(prose).toContain("Never the click path of that system's screens");
  });
});

describe('the three audited FB-1096 replies, word for word, are held back as written (ISS-1798)', () => {
  // the gwork-thread replies of 2026-12-12 (17:47:49, 17:53:18, 18:05:13 UTC), in Vietnamese as posted
  const REAL = [
    '@chuongld Dạ, Forge kết nối repo gwork qua một GitHub App, nên anh chỉ cần chấp nhận thêm một quyền đọc cho app đó:\n1. Mở https://github.com/organizations/SidCorp-co/settings/installations/171606736\n2. Nếu GitHub hiện yêu cầu quyền mới "Administration: read", anh bấm chấp nhận.\nNếu chưa thấy yêu cầu đó thì phía Forge phải thêm quyền vào app trước; em đã báo bên Forge, có là em báo anh. Anh chấp nhận xong là bản được gộp và lên ngay.', // i18n-allow: a real post
    '@chuongld Dạ đúng trang đó ạ:\n1. Mục Repository permissions → dòng Administration → chọn Read-only → bấm Save changes ở cuối trang.\n2. Sau đó mở https://github.com/organizations/SidCorp-co/settings/installations/171606736, sẽ có yêu cầu quyền mới → bấm chấp nhận.\nXong hai bước là bản gwork được gộp và lên.', // i18n-allow: a real post
    '@chuongld Dạ, vừa thử gộp lại vẫn bị GitHub chặn. Thêm quyền trên app chưa đủ: repo gwork còn phải chấp nhận quyền đó. Anh mở https://github.com/organizations/SidCorp-co/settings/installations/171606736: nếu có dòng báo app xin quyền mới kèm nút Accept thì anh bấm Accept. Nếu không có dòng đó thì quyền đã vào, chỉ cần chờ khoảng một giờ để khóa cũ của Forge hết hạn. Forge tự thử gộp lại liên tục; gộp được là em báo anh.', // i18n-allow: a real post
  ];
  const OUTCOME_VI =
    'Dạ, app cần được chấp nhận quyền mới ở tổ chức GitHub, việc này chỉ chủ tổ chức làm được; xong là bản được gộp.'; // i18n-allow: the outcome and who can do it
  const SELF_ACT = 'Em sẽ bấm Accept khi có quyền, anh chỉ cần báo em.'; // i18n-allow: the agent's own act is no direction
  const lines = (text: string, roomKind: 'support' | 'operations') =>
    codeFindings({ text, roomKind, apiHosts: [], reads } as AuditedReply)
      .filter((f) => f.line === 'no_ui_directions')
      .map((f) => f.line);

  it.each(['support', 'operations'] as const)('holds each back in a %s room', (roomKind) => {
    for (const text of REAL) expect(lines(text, roomKind), text).toEqual(['no_ui_directions']);
  });
  it('lets the outcome and who can do it through, and the agent’s own act', () => {
    expect(lines(OUTCOME_VI, 'support')).toEqual([]);
    expect(lines(SELF_ACT, 'support')).toEqual([]);
  });
  it('leaves a bare press in a reply naming no outside system to a product room', () => {
    expect(lines('Anh bấm Save ở trang đơn hàng nhé.', 'support')).toEqual([]); // i18n-allow: a product's own screen
  });
});

describe('a release is current from the release record, and a notice with an answer stays short (ISS-1795)', () => {
  it('teaches the record as the ground and the short form for both', () => {
    expect(prose).toContain(
      "That a release is current is the release record's word, read in this turn with support.releases",
    );
    expect(prose).toContain('never a read of the download endpoint, the file or the page it names');
    expect(prose).toContain(
      'keep the short form: the answer first in one line, the notice in one more, in one post and with no recap',
    );
  });
});

describe('a release said current with no release read this turn is named by the audit (ISS-1795, FB-1093)', () => {
  // the FB-1093 shapes: "released" told from a record or an earlier read, the download endpoint unread
  const CURRENT = [
    'Đã phát hành bản 0.30.0 rồi ạ, anh cài lại là được.', // i18n-allow: a reply of FB-1093
    'The release 0.31.0 is live now, so the script you downloaded is current.',
  ];
  const named = (text: string, turn: Partial<typeof reads>, served: boolean) =>
    codeFindings({
      text,
      roomKind: 'support',
      apiHosts: [],
      reads: { ...reads, thisTurn: false, looked: false, ...turn, servedRead: served },
    } as AuditedReply).map((f) => f.line);

  it.each(CURRENT)('names %s where the turn read no release', (text) => {
    expect(named(text, {}, false)).toContain('accurate');
  });
  it.each(CURRENT)('names nothing of %s after a release read of the turn', (text) => {
    expect(named(text, { thisTurn: true }, true)).not.toContain('accurate');
  });
});

describe('a screen is verified before clicks are given, and a credential reset names its follow-on (ISS-1811)', () => {
  it('teaches the gap, the guide that follows, and the private hand-over', () => {
    expect(prose).toContain(
      'A reply that did not look gives no inferred clicks and no conclusion about what the screen allows',
    );
    expect(prose).toContain('an illustrated guide follows in this thread, never a date');
    expect(prose).toContain('arrives in one message as one PDF with a picture per step');
    expect(prose).toContain(
      'hand each new credential privately to the one account holder it belongs to, never in the room, never in a picture',
    );
  });
});
