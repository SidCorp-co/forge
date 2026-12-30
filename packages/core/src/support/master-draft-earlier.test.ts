// @direct-test-of packages/core/src/support/master-draft-earlier.ts
// @direct-test-of packages/core/src/support/master-draft-check.ts
// @direct-test-of packages/core/src/support/master-draft-repeat.ts
// The draft check names the master's own earlier posts and says when it could not read the thread (FB-1313).

import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ rows: vi.fn() }));
vi.mock('../db/client.js', () => ({
  db: {
    select: () => ({
      from: () => ({
        innerJoin: () => ({ where: () => ({ orderBy: () => ({ limit: m.rows }) }) }),
        where: () => ({}),
      }),
    }),
  },
}));
vi.mock('./master-post.js', () => ({ TOOL: 'master_post' }));
vi.mock('./post-reach.js', () => ({
  masterReach: async () => ({ rooms: [{ room: { rid: 'OPS', kind: 'operations' } }] }),
}));
vi.mock('./released-claim.js', () => ({ postClaimRefusal: async () => null }));
vi.mock('./screen.js', () => ({ keyPrefixesFor: async () => ['ISS'] }));
vi.mock('./master-draft-notice.js', () => ({
  noticeLinesOfThread: async () => [],
  noticeLinesMissing: () => [],
  noticeMissingNote: () => '',
}));
vi.mock('./master-post-matter.js', () => ({ toldNote: async () => '' }));
vi.mock('./master-draft-answered.js', async (original) => ({
  ...(await original<typeof import('./master-draft-answered.js')>()),
  answeredInThread: async () => [],
  decidedAboutDraft: async () => [],
}));
vi.mock('./untracked-take.js', () => ({
  untrackedInThread: async () => [],
  untrackedTakeNote: () => '',
}));

import { masterDraftCheck } from './master-draft-check.js';

const actor = { userId: 'u', projectId: 'p' };
const check = async (draft = 'The export is fixed.') => {
  const out = await masterDraftCheck(actor, { draft, rid: 'OPS', thread: 't1' });
  return out.ok ? out.value : null;
};
const line = (over: object) => ({
  tool: 'master_post',
  projectId: 'p',
  forProject: null,
  at: new Date('2026-12-24T09:46:00Z'),
  text: 'The export is fixed and live for every store that asked for it last week, try again.',
  kind: 'tool_call',
  actorKind: 'agent',
  label: null,
  ...over,
});
const said = (label: string, at: string, text = 'ok') =>
  line({ tool: null, kind: 'message_in', actorKind: 'member', label, at: new Date(at), text });

beforeEach(() => {
  m.rows.mockReset();
});

describe('the draft check shows what the master already posted in the thread (ISS-2287 c23, c24, c25)', () => {
  it('names each earlier post by time and first words, and refuses nothing', async () => {
    m.rows.mockResolvedValue([line({}), line({ forProject: 'other', text: 'not mine' })]);
    const out = await check();
    expect(out?.note).toContain('2026-12-24T09:46:00.000Z "The export is fixed and live for');
    expect(out?.note).not.toContain('not mine');
  });

  it.each([
    ['an empty record', () => m.rows.mockResolvedValue([])],
    [
      'a read that fails',
      () =>
        m.rows.mockImplementation(async () => {
          throw new Error('unreadable');
        }),
    ],
  ])('says in plain words that the lines could not be read: %s', async (_, plant) => {
    plant();
    expect((await check())?.note).toContain('could not be read');
  });
});

// FB-1737, the 12-29 shape: the ask sat on line 3 of an earlier post, past the cut, and was asked again.
const askedAt = new Date('2026-12-29T03:02:00Z');
const earlierAsk = line({
  at: askedAt,
  text: [
    'The import fix is on dev and the job reran clean.',
    'Two server commands remain before stores see it.',
    '@ops-lead please approve these 2 commands: pnpm db:migrate and pnpm cache:warm.',
    'I run them the minute you say yes.',
  ].join('\n'),
});
const sameAsk = '@ops-lead please approve the 2 commands, pnpm db:migrate and pnpm cache:warm?';
const REPEAT = 'ROOM_REPLY_REPEATED_ASK';
const repeatFlags = (out: Awaited<ReturnType<typeof check>>) =>
  (out?.flags ?? []).filter((f) => f.startsWith(REPEAT));

describe('an earlier ask still unanswered is shown, and a draft asking it again is flagged (FB-1737)', () => {
  it('shows the ask on line 3 of the unanswered post and flags the same ask to the same person', async () => {
    m.rows.mockResolvedValue([earlierAsk]);
    const out = await check(sameAsk);
    expect(out).not.toBeNull();
    expect(out?.note).toContain(
      'please approve these 2 commands: pnpm db:migrate and pnpm cache:warm',
    );
    expect(out?.note).toContain('Nothing is refused');
    const [flag] = repeatFlags(out);
    expect(flag).toContain('@ops-lead');
    expect(flag).toContain('2026-12-29T03:02:00.000Z');
    expect(flag).toMatch(/wait|follow up/u);
  });

  it('a later message of someone else does not answer it', async () => {
    m.rows.mockResolvedValue([said('store-owner', '2026-12-29T03:10:00Z'), earlierAsk]);
    expect(repeatFlags(await check(sameAsk))).toHaveLength(1);
  });

  it('flags nothing once the person asked answered after the ask, and shows it unanswered no more', async () => {
    m.rows.mockResolvedValue([
      said('Ops-Lead', '2026-12-29T03:20:00Z', 'yes, run both'),
      earlierAsk,
    ]);
    const out = await check(sameAsk);
    expect(repeatFlags(out)).toEqual([]);
    expect(out?.note).not.toContain('pnpm cache:warm');
  });

  it('flags nothing when the same ask goes to another person', async () => {
    m.rows.mockResolvedValue([earlierAsk]);
    expect(repeatFlags(await check(sameAsk.replace('@ops-lead', '@store-owner')))).toEqual([]);
  });

  it('flags nothing when the same person is asked about another thing, and still shows the open ask', async () => {
    m.rows.mockResolvedValue([earlierAsk]);
    const out = await check('@ops-lead can you check the invoice export for store 12?');
    expect(repeatFlags(out)).toEqual([]);
    expect(out?.note).toContain('pnpm cache:warm');
  });

  it('flags nothing for a draft that only reports', async () => {
    m.rows.mockResolvedValue([earlierAsk]);
    expect(
      repeatFlags(await check('Both commands ran: pnpm db:migrate and pnpm cache:warm are done.')),
    ).toEqual([]);
  });
});

// FB-1801, 29 December in Forge-Dev: a second numbered ask went into a thread whose first was unanswered, and the owner's bare "1" landed on both.
const FIRST_ASK =
  'Anh cho em kiểm thật việc đặt giá trị bí mật vào biến trên staging AdminHub nhé?\n1. Thêm 1 biến thử trên stg — vài phút, xoá ngay.\n2. Chỉ test tự động — chưa chứng minh trên máy thật.\nĐề xuất 1 vì chỉ máy thật chứng minh giá trị thật được đặt vào.\nAnh trả lời 1 hoặc 2.'; // i18n-allow: FB-1801's first ask, 06:41 UTC, as posted
const SECOND_ASK =
  'Anh có muốn đổi mật khẩu DB của SSO (tài khoản new_sid_sso) không? Nó bị lộ trong container rác trên sid-xeon-1, em đã xoá và sửa chỗ gây ra.\n1. Đổi ngay — vài phút, cập nhật app SSO.\n2. Giữ nguyên — chỉ người vào được máy này thấy.\nĐề xuất 1 vì mật khẩu đã nằm trong nhật ký phiên làm việc.\nAnh trả lời 1 hoặc 2.'; // i18n-allow: FB-1801's second ask, 08:33 UTC, as posted
const REPORT_ONLY = 'Mật khẩu DB của SSO đã đổi, app SSO chạy bình thường.'; // i18n-allow: a planted report that asks nothing
const FOLDED =
  '1. Kiểm thật biến bí mật trên staging AdminHub?\na) Thêm 1 biến thử trên stg — vài phút\nb) Chỉ test tự động — chưa chứng minh\n2. Đổi mật khẩu DB của SSO?\na) Đổi ngay — vài phút\nb) Giữ nguyên — vẫn lộ\nĐề xuất 1a 2a vì chỉ máy thật chứng minh, mật khẩu đã lộ.\nAnh trả lời 1a 2a.'; // i18n-allow: the two asks folded into one lettered block
const UNNUMBERED = 'Anh xem giúp em trang staging AdminHub nhé?'; // i18n-allow: an earlier ask with no numbered options
const firstAsk = line({ at: new Date('2026-12-29T06:41:06Z'), kind: 'routed', text: FIRST_ASK });
const SECOND = 'ROOM_REPLY_SECOND_OPEN_ASK';
const secondFlags = (out: Awaited<ReturnType<typeof check>>) =>
  (out?.flags ?? []).filter((f) => f.startsWith(SECOND));

describe('a second numbered ask while the first is unanswered is advised to fold or wait (ISS-2287 c51, FB-1801)', () => {
  it('names the earlier question and advises one lettered block or waiting, refusing nothing', async () => {
    m.rows.mockResolvedValue([firstAsk]);
    const out = await check(SECOND_ASK);
    expect(out).not.toBeNull();
    expect(repeatFlags(out)).toEqual([]);
    const [flag] = secondFlags(out);
    expect(flag).toContain('2026-12-29T06:41:06.000Z');
    expect(flag).toContain('staging AdminHub');
    expect(flag).toContain('Reply 1a 2b');
    expect(flag).toMatch(/wait/u);
    expect(flag).toContain('nothing is refused');
  });

  it('gives no such advice once the first was answered', async () => {
    m.rows.mockResolvedValue([said('chuongld', '2026-12-29T07:10:00Z', '1'), firstAsk]);
    expect(secondFlags(await check(SECOND_ASK))).toEqual([]);
  });

  it('gives no such advice to a draft that asks nothing', async () => {
    m.rows.mockResolvedValue([firstAsk]);
    expect(secondFlags(await check(REPORT_ONLY))).toEqual([]);
  });

  it('gives no such advice to the folded block itself, nor calls it a repeat', async () => {
    m.rows.mockResolvedValue([firstAsk]);
    const folded = FOLDED;
    const out = await check(folded);
    expect(secondFlags(out)).toEqual([]);
    expect(repeatFlags(out)).toEqual([]);
  });

  it('gives no such advice when the earlier unanswered post asked no numbered question', async () => {
    m.rows.mockResolvedValue([
      line({
        at: new Date('2026-12-29T06:41:06Z'),
        text: UNNUMBERED,
      }),
    ]);
    expect(secondFlags(await check(SECOND_ASK))).toEqual([]);
  });
});
