// @direct-test-of packages/core/src/support/master-draft-check.ts

import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ reach: vi.fn(), claim: vi.fn() }));
vi.mock('./released-claim.js', () => ({ postClaimRefusal: m.claim }));
vi.mock('./master-post.js', () => ({ TOOL: 'master_post' }));
vi.mock('./post-reach.js', () => ({ masterReach: m.reach }));
vi.mock('./master-voice-post.js', () => ({ isVoiced: async () => true }));
vi.mock('../issues/record-events/decision-read.js', () => ({
  reasonedDecisionsOn: async () => [],
}));
vi.mock('../db/client.js', () => ({
  db: {
    select: () => ({
      from: () => ({ where: () => ({ orderBy: () => ({ limit: async () => [] }) }) }),
    }),
  },
}));
vi.mock('./screen.js', () => ({ keyPrefixesFor: async () => ['ISS', 'FB', 'REQ'] }));
vi.mock('./room-decision-search.js', () => ({
  findRoomDecisions: async () => ({ ok: true, value: { about: '', decisions: [] } }),
}));

import { supportMasterPostRequestSchema } from '@forge/contracts/support-channel';
import { masterDraftCheck } from './master-draft-check.js';
import { ASK_BLOCK } from './reply-shape.js';

const actor = { userId: 'u', projectId: 'p' };
const team = { room: { rid: 'OPS', kind: 'operations' } };

beforeEach(() => {
  vi.resetAllMocks();
  m.reach.mockResolvedValue({ rooms: [team], own: [team], followed: [] });
});

// biome-ignore format: the planted drafts stay on the one line the language directive covers
const VI = ['Đã sửa ISS-2111, em báo lại sau.', 'Bản a001cb2fc đã chạy.', 'Xem 63f1e342-556c-45c5-b4dc-afb950533d37 nhé.', 'Chị xem tin awJYu3uZRCCJ4XFiz giúp em.', 'Em deploy lúc 04:09Z rồi.', 'Tôi đã deploy xong.', 'Babo đã trả lời chị rồi.', 'Em đã sửa xong lỗi xuất file, bản mới chạy từ 11:09 giờ VN.', 'Mình đã sửa xong.', 'Bọn mình đã sửa xong lỗi đăng nhập.', 'Dạ, mình kiểm tra rồi ạ.', 'Anh cứ để đó, mình sẽ làm ngay.', 'Chúng mình gửi anh bản mới.', 'Em đã sửa xong, anh kiểm tra lại máy của mình giúp em nhé.', 'Chị Lan nói "bên mình cần gấp", em đã ghi lại.', 'Bên mình có cần hỗ trợ thêm không ạ?', 'Mình đã thử tải lại trang chưa ạ?', 'Em đã sửa xong, anh xem máy mình đã cập nhật chưa nhé.'] as const, [approval, approvalStepped] = ['Anh duyệt bản 0.39.1 lên production không?\n1. Duyệt: em triển khai rồi kiểm trên production\n2. Chưa duyệt: giữ nguyên bản cũ\nĐề xuất 1 vì đã kiểm xong trên staging.\nTrả lời 1 hoặc 2', 'Anh duyệt bản 0.39.1 lên production không?\n1. Duyệt → em phát hành\n2. Chưa duyệt → giữ bản cũ\nĐề xuất 1 vì đã kiểm.\nTrả lời 1 hoặc 2'] as const, [asked, backgroundFirst, steps] = ['@chuongld Ai cấp lại mã Rocket.Chat cho SSO được ạ?\n1. Anh hoặc anh Thanh (em đề xuất)\n2. Người khác giữ admin RC, anh cho em tên\nAnh trả lời 1 hoặc 2.\nVì mã cũ hết hạn nên SSO chưa gửi được tin vào phòng.', 'Mã cũ của SSO đã hết hạn từ sáng nay.\nAi cấp lại mã Rocket.Chat cho SSO được ạ?\n1. Anh hoặc anh Thanh (em đề xuất)\n2. Người khác giữ admin RC, anh cho em tên\nAnh trả lời 1 hoặc 2.', 'Anh làm giúp em được không ạ?\n1. Anh mở trang quản trị Rocket.Chat\n2. Anh tạo mã mới rồi gửi cho em\n3. Em kiểm lại rồi báo anh'] as const, [statusPast, askToApprove] = ['@chuongld Bản SSO 0.39.4 anh duyệt đã chạy thật trên production từ 21:15 (giờ VN).', 'Anh duyệt bản SSO 0.39.4 lên production.'] as const; // i18n-allow: planted Vietnamese drafts, and the FB-1859, FB-1863 and FB-1876 plants

describe('a draft to a person names no internal code, writes Vietnam time and one voice (ISS-2111 c19)', () => {
  it.each([
    [VI[0], /issue key "ISS-2111"/],
    [VI[1], /commit sha "a001cb2fc"/],
    [VI[2], /run or record id/],
    [VI[3], /a message id to a person: "awJYu3uZRCCJ4XFiz"/],
    [VI[4], /a time in UTC: "04:09Z"/],
    [VI[5], /another voice: "T/],
    [VI[6], /another voice: "Babo"/],
  ])('red: %s is flagged by name', async (draft, flag) => {
    const out = await masterDraftCheck(actor, { draft });
    expect(out.ok && out.value.flags.join(' ')).toMatch(flag);
  });

  it.each(VI.slice(8, 13))(
    'red: the speaker voice in %s is flagged as another voice',
    async (draft) => {
      const out = await masterDraftCheck(actor, { draft });
      expect(out.ok && out.value.flags.join(' ')).toMatch(/another voice: "/);
    },
  );

  it.each(VI.slice(13))(
    'green: a first person that may be the reader in %s has no voice flag',
    async (draft) => {
      const out = await masterDraftCheck(actor, { draft });
      expect(out.ok && out.value.flags.join(' ')).not.toMatch(/another voice/);
    },
  );

  it('names the draft’s own time in Vietnam time, never a fixed example (ISS-2111 c19)', async () => {
    const flags = async (draft: string) => {
      const out = await masterDraftCheck(actor, { draft });
      return out.ok ? out.value.flags.join(' ') : '';
    };
    const advice = await flags('Deploy ran at 04:09Z, check at 2026-12-26T18:30.');
    expect(advice).toContain('"04:09Z" is "11:09 (UTC+7)"');
    expect(advice).toContain('"2026-12-26T18:30" is "01:30 (UTC+7)", the next day');
    const other = await flags('Deploy ran at 02:15 UTC.');
    expect(other).toContain('"02:15 UTC" is "09:15 (UTC+7)"');
    expect(other).not.toContain('11:09');
  });

  it('green: the same news in plain words, Vietnam time and em has no flag', async () => {
    const out = await masterDraftCheck(actor, { draft: VI[7] });
    expect(out.ok && out.value.flags).toEqual([]);
  });
});

describe('a master reads a draft', () => {
  it('red: a seven-line report is flagged by name, and nothing is refused', async () => {
    const out = await masterDraftCheck(actor, { draft: '1\n2\n3\n4\n5\n6\n7' });
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.value.flags.join(' ')).toMatch(/it runs 7 lines/);
  });

  it('red: a question with options and no recommendation is flagged', async () => {
    const out = await masterDraftCheck(actor, { draft: 'Which?\n1) A - cheap\n2) B - slow' });
    expect(out.ok && out.value.flags.join(' ')).toMatch(/no line recommending/);
  });

  it('a status naming what the person approved asks nothing, so it owes no recommendation (ISS-2287 c58)', async () => {
    const said = await masterDraftCheck(actor, { draft: statusPast });
    expect(said.ok && said.value.flags.join(' ')).not.toMatch(/ROOM_REPLY_NO_RECOMMENDATION/);
    const ask = await masterDraftCheck(actor, { draft: askToApprove });
    expect(ask.ok && ask.value.flags.join(' ')).toMatch(/ROOM_REPLY_NO_RECOMMENDATION/);
  });

  it('green: a short outcome keeps the shape', async () => {
    const out = await masterDraftCheck(actor, { draft: 'Done: live.' });
    expect(out.ok && out.value.flags).toEqual([]);
  });

  it('an operations room reads the lower 3-line bar', async () => {
    const out = await masterDraftCheck(actor, { draft: 'a\nb\nc\nd' });
    expect(out.ok && out.value.flags.join(' ')).toMatch(/over the 3-line limit/);
  });

  it('green: the guide’s own four-line question block keep the shape in an operations room (ISS-2045 c1)', async () => {
    const out = await masterDraftCheck(actor, { draft: ASK_BLOCK });
    expect(out.ok && out.value.flags).toEqual([]);
  });

  it('red: a choice ASKED inside a paragraph is reported as a finding, and the post is not refused (ISS-2045 c1)', async () => {
    const out = await masterDraftCheck(actor, {
      draft:
        'It is blocked. Should it go on either by asking the owner for the key or by rebuilding on the old one?',
    });
    expect(out.ok && out.value.flags.join(' ')).toMatch(/choice inside a paragraph/);
  });

  it.each([
    'It is blocked. It can go on either by asking the owner for the key or by rebuilding on the old one.',
    'Em kiểm hoặc sửa xong rồi, bản mới đã chạy.', // i18n-allow: a Vietnamese statement holding the word hoặc
    'Either way the export is live now.',
  ])(
    'green: a statement holding "or" or "either" is no choice (ISS-2045 c1): %s',
    async (draft) => {
      const out = await masterDraftCheck(actor, { draft });
      expect(out.ok && out.value.flags.join(' ')).not.toMatch(/choice inside a paragraph/);
      expect(out.ok && out.value.flags.join(' ')).not.toMatch(/recommending/);
    },
  );

  it('green: a numbered status is no option block, so it asks for no recommendation (ISS-2045 c2)', async () => {
    const out = await masterDraftCheck(actor, {
      draft: 'Landed:\n1. ISS-1 merged\n2. ISS-2 merged',
    });
    expect(out.ok && out.value.flags.join(' ')).not.toMatch(/recommending|option/);
  });

  it('red: a block of the lines the guide allows is still held to its recommendation', async () => {
    const out = await masterDraftCheck(actor, {
      draft: 'Which?\n1) A - cheap\n2) B - slow\n3) C - late',
    });
    expect(out.ok && out.value.flags.join(' ')).toMatch(/no line recommending/);
  });

  it('a draft sent without its thread is told the exact call that reads the thread (ISS-2129 c4)', async () => {
    const out = await masterDraftCheck(actor, { draft: 'Done: live.' });
    expect(out.ok && out.value.note).toContain('"thread": "<thread you post into>"');
  });

  it('a statement that answers is not held to the question block, whatever its length of words (ISS-2129 c4)', async () => {
    const out = await masterDraftCheck(actor, { draft: 'Mai created it for the customer, done.' });
    expect(out.ok && out.value.flags).toEqual([]);
  });

  it('a room it does not post in is refused by name', async () => {
    const out = await masterDraftCheck(actor, { draft: 'x', rid: 'NOPE' });
    expect(out.ok).toBe(false);
  });
});

describe('a draft is read by the released check the post runs (ISS-2287, FB-1324)', () => {
  it('says the refusal the post would meet, and refuses nothing', async () => {
    m.claim.mockResolvedValue({
      ok: false,
      refusals: [
        { code: 'SUPPORT_RELEASED_NOT_SERVED', path: '/text', detail: '"live" is not so yet.' },
      ],
    });
    const out = await masterDraftCheck(actor, { draft: 'The fix is released.' });
    expect(out.ok && out.value.flags.join(' ')).toContain('SUPPORT_RELEASED_NOT_SERVED');
    expect(m.claim).toHaveBeenCalledWith('p', { text: 'The fix is released.' }, '');
  });
});

describe('the picture flag says how the one who asked makes the picture (ISS-2318 c4)', () => {
  const screen = 'The refund button sits top right of the order.\nOpen the order to see it.';
  const flow = 'Once paid, the order is packed; after that it ships.';
  // the thread's own reads are the integration test's (support-master-voice-doors-e2e): here the room fills in
  const flagsOf = async (draft: string) => {
    const r = await masterDraftCheck(actor, { draft, rid: 'OPS' });
    if (!r.ok) throw new Error(r.refusals[0]?.code);
    return r.value.flags.join('\n');
  };
  /** The post the flag names, as `forge-runner api` sends it: the checkout file read into `contentBase64`. */
  const followed = (flags: string) => {
    const call = /forge-runner api projects\/p\/support\/master-posts -X POST -d '([^']+)'/.exec(
      flags,
    );
    if (!call?.[1]) throw new Error('the flag names no master-posts call');
    const body = JSON.parse(call[1]) as { attachments: Record<string, unknown>[] };
    body.attachments = body.attachments.map((a) => ({ ...a, contentBase64: 'iVBORw0KGgo=' }));
    return supportMasterPostRequestSchema.safeParse({ ...body, thread: 'T1', text: screen });
  };

  it("a master's screen flag names the exact calls: open a box, mark, shoot, post to this room with it", async () => {
    const flags = await flagsOf(screen);
    expect(flags).toContain('(ROOM_REPLY_SCREEN_NO_PICTURE)');
    expect(flags).toContain(
      `forge-runner api projects/p/boxes -X POST -d '{"mode":"browser","url":"<the page>"}'`,
    );
    expect(flags).toMatch(/forge-runner box mark <box> --selector/);
    expect(flags).toContain('forge-runner box act <box> -- screenshot "$PWD/shot.png"');
    expect(flags).toContain('"attachments":[{"target":"checkout","path":"shot.png"}]');
    expect(flags).not.toMatch(/support\.look/);
    const post = followed(flags);
    expect(post.success, JSON.stringify(post.error?.issues)).toBe(true);
    expect(post.data).toMatchObject({ rid: 'OPS' });
  });

  it("a master's flow flag opens the steps as a table in a box and posts it the same way", async () => {
    const flags = await flagsOf(flow);
    expect(flags).toContain('(ROOM_REPLY_FLOW_NO_PICTURE)');
    expect(flags).toMatch(/"url":"data:text\/html,<table/);
    expect(flags).toContain('"attachments":[{"target":"checkout","path":"shot.png"}]');
    expect(flags).not.toMatch(/no render door|support\.render/);
    expect(followed(flags).success).toBe(true);
  });

  it.each([
    approval,
    approvalStepped,
    'Do you approve 0.39.1 for production?\n1. Approve - I ship it, then check it on production\n2. Not yet - the old build stays\nI recommend 1: it passed staging.\nReply 1 or 2',
  ])('an approve or decline block owes no flow picture (ISS-2287 c55): %s', async (draft) => {
    expect(await flagsOf(draft)).not.toContain('ROOM_REPLY_FLOW_NO_PICTURE');
  });

  it('a choice between flows still owes its picture (ISS-2287 c55)', async () => {
    const flows =
      'Which flow should orders take?\n1. Paid, then packed, then shipped\n2. Packed first, then paid, then shipped\nI recommend 1: fewer returns.\nReply 1 or 2';
    expect(await flagsOf(flows)).toContain('(ROOM_REPLY_FLOW_NO_PICTURE)');
  });

  it.each([
    asked,
    'Do you approve 0.39.1 for production?\n1. Ship 0.39.1 now (recommended)\n2. Hold it a day, the old build stays\nReply 1 or 2.\nIt passed staging this morning.',
  ])(
    'a question-first ask with numbered options, one recommended, owes no background or flow finding (ISS-2287 c56): %s',
    async (draft) => {
      const flags = await flagsOf(draft);
      expect(flags).not.toContain('ROOM_REPLY_BACKGROUND_FIRST');
      expect(flags).not.toContain('ROOM_REPLY_FLOW_NO_PICTURE');
    },
  );

  it('background above the question, or options that are steps, are still named (ISS-2287 c56)', async () => {
    expect(await flagsOf(backgroundFirst)).toContain('(ROOM_REPLY_BACKGROUND_FIRST)');
    expect(await flagsOf(steps)).toContain('(ROOM_REPLY_FLOW_NO_PICTURE)');
  });

  it('a draft that already carries its picture is owed none', async () => {
    const r = await masterDraftCheck(actor, {
      draft: screen,
      rid: 'OPS',
      attached: ['marked_screenshot'],
    });
    expect(r.ok && r.value.flags.join()).not.toMatch(/NO_PICTURE/);
  });
});
