// @direct-test-of packages/core/src/support/reply-shape.ts

import { describe, expect, it } from 'vitest';
import { getGuide } from '../guides/registry.js';
import { DIRECT_NUDGE, NUDGE } from '../masters/pass-order.js';
import { draftFacts } from './draft-check.js';
import { operationsBrief } from './ops-prompt.js';
import { supportBrief } from './prompt.js';
import { REPLAYED } from './reply-shape.fixture.js';
import { ASK_BLOCK, ROOM_REPLY_SHAPE, roomReplyMaxLines, shapeFindingsIn } from './reply-shape.js';

const rules = (text: string, max?: number) => shapeFindingsIn(text, max).map((f) => f.rule);

// biome-ignore format: the planted Vietnamese stays on the one line the language directive covers
const VI = ['Remap hay chờ?', 'Đề xuất: 1 vì hoàn tác được.', 'Chào anh Chương,\nBản sửa đã chạy.', 'Em đã kiểm tra lại toàn bộ đơn hàng.\nĐơn đã lưu.', 'Dạ đã sửa xong.\nAnh thử lại giúp em.'] as const, J11 = { one: 'Anh muốn chạy lại bản dựng lúc nào?\n1) Ngay hôm nay\n2) Tối mai - chậm một ngày\nĐề xuất: 1 vì máy đã rảnh.', reply: 'Trả lời: 1 hoặc 2', two: 'Hai việc cần anh chọn.\n1. Bản nào?\na) Mới - phải map lại\nb) Cũ - thiếu dòng\n2. Khi nào?\na) Ngay - khóa một lúc\nb) Tối nay - dữ liệu muộn\nĐề xuất: 1a, 2b vì tối không ai làm.', twoReply: 'Trả lời: 1a 2b', greet: ['Xin chào anh!', 'Em chào anh.', 'Dạ anh ơi,', 'Chào cả nhà ạ!', 'Hello team,'], outcome: 'Bản sửa đã lên dev.', screen: 'Nút Hoàn tiền nằm góc trên bên phải đơn hàng.\nBấm vào, chọn món, xác nhận.', flow: 'Đổi trả đi qua bốn bước.\nKhách gửi yêu cầu, cửa hàng duyệt, hàng về, hoàn tiền.' } as const; // i18n-allow: planted Vietnamese replies, the J11 judge's among them

const block = (head: string, rec = 'I recommend 1: it can be reverted.') =>
  `${head}\n1) Remap - minutes, reversible\n2) Wait - nothing changes\n${rec}\nReply 1 or 2`;

describe('a question to a person is one block, and each break names its rule (ISS-2318 c2, REQ-112 BC-2)', () => {
  it('a context paragraph on the question line is background above the question', () => {
    expect(rules(block('The supplier changed the file last week. Remap or wait?'))).toEqual([
      'ROOM_REPLY_BACKGROUND_FIRST',
    ]);
    expect(rules(block('Remap or wait?'))).toEqual([]);
  });

  it('a recommendation gives its reason', () => {
    expect(rules(block('Remap or wait?', 'I recommend 1.'))).toEqual(['ROOM_REPLY_NO_REASON']);
    expect(rules(block(VI[0], VI[1]))).toEqual([]);
  });

  it('each option that is not recommended says its cost', () => {
    expect(
      rules(
        'Remap or wait?\n1) Remap - minutes\n2) Wait\nI recommend 1: it can be reverted.\nReply 1 or 2',
      ),
    ).toEqual(['ROOM_REPLY_OPTION_NO_COST']);
    expect(
      rules(
        'Remap or wait?\n1) Remap\n2) Wait - a day\nI recommend 1: it can be reverted.\nReply 1 or 2',
      ),
    ).toEqual([]);
  });

  it('several questions show how to answer them', () => {
    const two = [
      '1. Which file?',
      'a) New - needs a remap',
      'b) Old - misses rows',
      '2. When?',
      'a) Now - brief lock',
      'b) Tonight - late data',
      'I recommend 1a 2b: no one is working then.',
      'Reply 1a 2b',
    ];
    expect(rules(two.join('\n'))).not.toContain('ROOM_REPLY_NO_ANSWER_SHAPE');
    expect(rules(two.join('\n').replaceAll('1a 2b', 'the first then the second'))).toContain(
      'ROOM_REPLY_NO_ANSWER_SHAPE',
    );
  });

  it('the draft check names the rule in its flag', () => {
    const facts = draftFacts({
      text: block('The supplier changed the file last week. Remap or wait?'),
      operations: false,
      previous: null,
      now: new Date(),
      roles: [],
      keyPrefixes: [],
    });
    expect(facts.flags.join()).toContain('(ROOM_REPLY_BACKGROUND_FIRST)');
  });
});

describe('a reply leads with the outcome within the room bar (ISS-2318 c3, REQ-112 BC-3)', () => {
  it.each([VI[2], 'I checked the logs and the queue.\nThe export works.', VI[3]])(
    'names a first line that is no outcome: %s',
    (text) => {
      expect(rules(text)).toEqual(['ROOM_REPLY_OUTCOME_NOT_FIRST']);
    },
  );

  it.each([VI[4], 'I checked the export: it works now.'])(
    'passes a first line that says the outcome: %s',
    (text) => {
      expect(rules(text)).toEqual([]);
    },
  );

  it('an operations room holds 3 lines, any other 5', () => {
    const four = 'a\nb\nc\nd';
    expect(rules(four, roomReplyMaxLines('operations'))).toEqual(['ROOM_REPLY_LENGTH']);
    expect(rules(four, roomReplyMaxLines('support'))).toEqual([]);
  });

  it('the replay set written through the guide breaks none of the added rules', () => {
    for (const r of REPLAYED) expect(rules(r.text), r.id).toEqual([]);
  });
});

describe('a link and a status list ask nothing (ISS-2287 c43, c44, FB-1504)', () => {
  const link = 'https://chat.sidcorp.co/group/Forge-Communicate?msg=awJYu3uZRCCJ4XFiz';

  it('reads no question in a link’s query mark, and still reads the question beside it', () => {
    expect(rules(`The release is live, details: ${link}`)).toEqual([]);
    expect(rules(`The release is live, details: ${link}\nDo you want the old one kept?`)).toContain(
      'ROOM_REPLY_NO_RECOMMENDATION',
    );
  });

  it('a two-bullet status closed by a recommendation is no option block', () => {
    const status = [
      '- The import landed and every one of the rows the supplier sent last week is now in the catalogue',
      '- The price sync runs tonight',
      'I recommend checking the prices tomorrow.',
    ].join('\n');
    expect(rules(`The import is done.\n${status}`)).toEqual([]);
  });

  it('a question with bullet options is still held to the block', () => {
    expect(rules('Which rule?\n- Flat fee - simple\n- By weight - fair')).toEqual([
      'ROOM_REPLY_NO_RECOMMENDATION',
      'ROOM_REPLY_NO_ANSWER_SHAPE',
    ]);
  });
});

describe('every posting role is handed the skill itself, not only its name (ISS-2318 c1)', () => {
  it('a room agent, an operations agent and a direct master each read the shape', () => {
    const operations = operationsBrief({
      role: { name: 'ops', persona: 'You are ops.', grants: ['read'] } as unknown as Parameters<
        typeof operationsBrief
      >[0]['role'],
      scope: 'org',
      reach: [],
    });
    const room = supportBrief({ projectName: 'P', product: null, tools: [] });
    for (const text of [room, operations, DIRECT_NUDGE]) expect(text).toContain(ROOM_REPLY_SHAPE);
    expect(NUDGE).toContain('at most 5 lines');
  });
});

describe('a question block shows how to answer it on its own line (ISS-2318 c2, J11)', () => {
  it('names a one-question block with no reply line', () => {
    expect(rules(J11.one)).toEqual(['ROOM_REPLY_NO_ANSWER_SHAPE']);
    expect(rules(`${J11.one}\n${J11.reply}`)).toEqual([]);
  });

  it('names a two-question block whose 1a 2a sits only in the recommendation', () => {
    expect(rules(J11.two)).toContain('ROOM_REPLY_NO_ANSWER_SHAPE');
    expect(rules(`${J11.two}\n${J11.twoReply}`)).not.toContain('ROOM_REPLY_NO_ANSWER_SHAPE');
  });

  it('the guide block keeps every rule, and the served guide teaches the reply line', async () => {
    expect(rules(ASK_BLOCK)).toEqual([]);
    const body = (await getGuide('room-reply'))?.body ?? '';
    expect(body).toContain('Đề xuất: <option> vì <reason>'); // i18n-allow: the recommendation line REQ-112 BC-2 names
    expect(body).toContain('1a 2a');
  });
});

describe('a first line of greeting words alone is no outcome, whatever the words (ISS-2318 c3, J11)', () => {
  it.each(J11.greet)('names %s above the outcome', (greeting) => {
    expect(rules(`${greeting}\n${J11.outcome}`)).toEqual(['ROOM_REPLY_OUTCOME_NOT_FIRST']);
  });

  it('a first line that says the outcome after a polite word passes', () => {
    expect(rules('Dạ, bản sửa đã lên dev.\nAnh thử lại giúp em.')).toEqual([]); // i18n-allow: a polite opener carrying the outcome
  });
});

describe('a screen gets a marked screenshot, a flow a diagram (ISS-2318 c4, REQ-112 BC-4)', () => {
  it('names a screen or a flow posted with no picture', () => {
    expect(shapeFindingsIn(J11.screen, undefined, []).map((f) => f.rule)).toEqual([
      'ROOM_REPLY_SCREEN_NO_PICTURE',
    ]);
    expect(shapeFindingsIn(J11.flow, undefined, []).map((f) => f.rule)).toEqual([
      'ROOM_REPLY_FLOW_NO_PICTURE',
    ]);
  });

  it('passes them with the picture, and reads no picture rule where the pictures are not known', () => {
    expect(shapeFindingsIn(J11.screen, undefined, ['marked_screenshot'])).toEqual([]);
    expect(shapeFindingsIn(J11.flow, undefined, ['diagram'])).toEqual([]);
    expect(shapeFindingsIn(J11.screen, undefined, ['diagram']).map((f) => f.rule)).toEqual([
      'ROOM_REPLY_SCREEN_NO_PICTURE',
    ]);
    expect(rules(J11.screen)).toEqual([]);
  });

  it('FB-1821: in a room no master voices, the master is told the call that carries the picture there', () => {
    const post = { projectId: 'p1', rid: 'R1', thread: 'T1' };
    const voiced = shapeFindingsIn(J11.screen, undefined, [], 'master', { ...post, voiced: true });
    expect(voiced[0]?.problem).toContain('/support/master-posts');
    const told = shapeFindingsIn(J11.screen, undefined, [], 'master', { ...post, voiced: false });
    expect(told[0]?.problem).toContain('/support/master-tells');
    expect(told[0]?.problem).not.toContain('/support/master-posts');
  });

  it('every replayed screen and flow answer is named once its picture is taken off', () => {
    for (const r of REPLAYED.filter((x) => x.about === 'screen' || x.about === 'flow')) {
      expect(shapeFindingsIn(r.text, undefined, r.images), r.id).toEqual([]);
      expect(
        shapeFindingsIn(r.text, undefined, []).map((f) => f.rule),
        r.id,
      ).toContain(
        r.about === 'screen' ? 'ROOM_REPLY_SCREEN_NO_PICTURE' : 'ROOM_REPLY_FLOW_NO_PICTURE',
      );
    }
    for (const r of REPLAYED.filter((x) => x.about === 'plain')) {
      expect(shapeFindingsIn(r.text, undefined, r.images), r.id).toEqual([]);
    }
  });

  it('the draft check reads the pictures it is told the post carries', () => {
    const facts = (pictures?: ('marked_screenshot' | 'diagram' | 'table')[]) =>
      draftFacts({
        text: J11.screen,
        operations: false,
        previous: null,
        now: new Date(),
        roles: [],
        keyPrefixes: [],
        pictures,
      }).flags.join();
    expect(facts()).toContain('(ROOM_REPLY_SCREEN_NO_PICTURE)');
    expect(facts(['marked_screenshot'])).not.toContain('NO_PICTURE');
  });
});

// biome-ignore format: the planted Vietnamese stays on the one line the language directive covers
const J15 = { greet: ['Chào buổi sáng cả nhà!', 'Cảm ơn anh đã chờ ạ.', 'Thanks for waiting!', 'Hey there 👋', '👋', 'Em xin phép báo cáo ạ.', 'Dạ em cảm ơn anh nhiều ạ :pray:', '@tuyen'], outcomes: ['Bản sửa đã lên dev.', 'The fix is live on dev.'], carried: ['Dạ, bản sửa đã lên dev.\nAnh thử lại giúp em.', 'Done: the fix is live.\nTry it again.', 'Thanks for waiting! The fix is live.\nTry it again.', 'Cảm ơn anh đã chờ, bản sửa đã lên dev.\nAnh thử lại giúp em.', 'Hi Tuyền, the export works now.\nTry it again.', 'Em xin phép báo cáo: bản sửa đã lên dev.\nAnh thử lại giúp em.'], viFlow: 'Đầu tiên anh mở Cài đặt, sau đó bấm Xuất.' } as const; // i18n-allow: planted Vietnamese replies, the J15 judge's among them

describe('a first line with no outcome in it reads as a greeting in any words (ISS-2318 c3, J15)', () => {
  it.each(J15.greet.flatMap((g) => J15.outcomes.map((o) => [g, o])))(
    'names %s above %s',
    (greeting, outcome) => {
      expect(rules(`${greeting}\n${outcome}`)).toEqual(['ROOM_REPLY_OUTCOME_NOT_FIRST']);
    },
  );

  it.each(J15.carried)('passes a first line that carries the outcome: %s', (text) => {
    expect(rules(text)).toEqual([]);
  });
});

describe('a flow or a stated choice is named in English as in Vietnamese (ISS-2318 c4, J15)', () => {
  const picture = (text: string, pictures: ('diagram' | 'table')[] = []) =>
    shapeFindingsIn(text, undefined, pictures).map((f) => f.rule);

  it.each([
    'First open Settings, then press Export.\nThe file lands in Downloads.',
    'First open Settings.\nThen press Export.',
    'The release flow is now: build, then staging, then the owner approves, then production.',
    'The approval flow is: staff creates the order, then the warehouse ships it.',
    'Here are the steps now: build, test on staging, ask the owner, release.',
    'You build it, then it goes to staging, then the owner approves it.',
    J15.viFlow,
    'There are two plans: roll back today and lose the new report, or wait for the patch on Friday.',
    'We can either roll back today or wait for the patch on Friday.',
    'Plan A rolls back today; plan B waits for the patch on Friday.',
  ])('names %s posted with no diagram or table', (text) => {
    expect(picture(text)).toEqual([
      /plan|either/iu.test(text) ? 'ROOM_REPLY_CHOICE_NO_PICTURE' : 'ROOM_REPLY_FLOW_NO_PICTURE',
    ]);
    expect(picture(text, ['diagram'])).toEqual([]);
    expect(picture(text, ['table'])).toEqual([]);
  });

  it('commands handed over in a fenced block are a procedure, approved or reported back alike', () => {
    const fence = '```\ncabyctl domain add news.example\ncabyctl cred issue news.example\n```';
    const approve = `Please approve these commands for the new sender:\n${fence}\nI recommend yes: it rolls back.`;
    const FLOW = 'ROOM_REPLY_FLOW_NO_PICTURE';
    expect(picture(approve)).toContain(FLOW);
    expect(picture(approve, ['diagram'])).not.toContain(FLOW);
    expect(
      picture(`The import failed with this log:\n${fence}\nI am fixing it now.`),
    ).not.toContain(FLOW);
    expect(picture('Please approve this command: `systemctl restart control`.')).not.toContain(
      FLOW,
    );
    const records =
      'Add this to the zone now:\n```\nTXT dkim v=DKIM1\n```\nThe key follows once its command is approved.';
    expect(picture(records)).not.toContain(FLOW);
  });

  it('reads no flow in a reply that only names one, and no table owed by a choice asked as a block', () => {
    expect(picture('The export flow is fixed.\nTry it again from Orders.')).toEqual([]);
    expect(picture(ASK_BLOCK)).toEqual([]);
    for (const r of REPLAYED.filter((x) => x.about === 'choice')) {
      expect(picture(r.text), r.id).toEqual([]);
    }
  });
});

// biome-ignore format: the planted Vietnamese stays on the one line the language directive covers
const J18 = { announce: ["Here is today's update.", 'Quick update for you all.', 'Let me give you an update on the export.', 'I wanted to let you know where things stand.', 'Just wanted to check in with a quick update for you all.', 'Em cập nhật tình hình cho anh nhé.', 'Em gửi anh thông tin ạ.', 'Dạ anh, em báo lại ạ.', 'Dạ em gửi anh cập nhật hôm nay nhé.'], outcomes: ['Exports now finish in 2 seconds.', 'Trang xuất báo cáo giờ chạy trong 2 giây.'], first: ['Exports now finish in 2 seconds.', 'Trang xuất báo cáo giờ chạy trong 2 giây.', 'Thanks to the new cache, exports now finish in 2 seconds.', 'Hi-res exports are live on dev.', 'Trang chào mừng mới đã lên dev.', 'Dạ, bản sửa đã lên dev.', 'Done: the fix is live.', 'Quick update: exports now finish in 2 seconds.', 'The status page now loads in 2 seconds.', 'Em sửa rồi, anh thử lại rồi báo em nhé.'], viFlow: 'Từ giờ đơn đi từ bán hàng sang quản lý, rồi sang kho, rồi đến giao hàng.', viChoice: 'Mình có thể giữ màn hình hiện tại hoặc chuyển bộ lọc lên thanh trên cùng.', pages: ['The crash you hit on the steps page is fixed on dev.', 'Lỗi ở trang quy trình đã sửa xong trên dev.'] } as const; // i18n-allow: planted Vietnamese replies, the J18 judge's among them

describe('a first line that only announces an update states no outcome (ISS-2318 c3, J18)', () => {
  it.each(J18.announce.flatMap((a) => J18.outcomes.map((o) => [a, o])))(
    'names %s above %s',
    (announce, outcome) => {
      expect(rules(`${announce}\n${outcome}`)).toEqual(['ROOM_REPLY_OUTCOME_NOT_FIRST']);
    },
  );

  it.each(J18.first)('passes a first line that leads with the outcome: %s', (first) => {
    expect(rules(`${first}\nTry it again.`)).toEqual([]);
  });
});

describe('a Vietnamese flow or choice is named as its English twin, and a page name is no flow (ISS-2318 c4, J18)', () => {
  const picture = (text: string, pictures: ('diagram' | 'table')[] = []) =>
    shapeFindingsIn(text, undefined, pictures).map((f) => f.rule);

  it('a Vietnamese flow told step after step owes a diagram', () => {
    expect(picture(J18.viFlow)).toEqual(['ROOM_REPLY_FLOW_NO_PICTURE']);
    expect(picture(J18.viFlow, ['diagram'])).toEqual([]);
  });

  it('a stated choice reports under its own code, in English as in Vietnamese', () => {
    expect(picture(J18.viChoice)).toEqual([
      'ROOM_REPLY_SCREEN_NO_PICTURE',
      'ROOM_REPLY_CHOICE_NO_PICTURE',
    ]);
    expect(picture(J18.viChoice, ['table'])).toEqual(['ROOM_REPLY_SCREEN_NO_PICTURE']);
    expect(picture('We can keep the old export or switch to the new one.')).toEqual([
      'ROOM_REPLY_CHOICE_NO_PICTURE',
    ]);
  });

  it('the guide names the choice code and the announcing first line', async () => {
    const body = (await getGuide('room-reply'))?.body ?? '';
    expect(body).toContain('`ROOM_REPLY_CHOICE_NO_PICTURE`');
    expect(body).toContain('no line that only announces an update');
  });

  it.each(J18.pages)('reads no flow in a page named steps: %s', (text) => {
    expect(picture(text)).toEqual([]);
  });
});

describe('the room-reply guide teaches each poster how to make and attach a picture (ISS-2318 c4)', () => {
  it('a room agent: a marked look and a render, posted in shots', async () => {
    const body = (await getGuide('room-reply'))?.body ?? '';
    expect(body).toMatch(/`support\.look` with `mark`.*`shots`/);
    expect(body).toMatch(/`support\.render`.*`shots`/);
  });

  it('a master: the exact calls of a marked Forge Box screenshot, and a table shot the same way', async () => {
    const body = (await getGuide('room-reply'))?.body ?? '';
    expect(body).toContain('forge-runner api projects/<projectId>/boxes -X POST');
    expect(body).toContain('forge-runner box mark');
    expect(body).toContain('-- screenshot "$PWD/shot.png"');
    expect(body).toContain('[{"target":"checkout","path":"shot.png"}]');
    expect(body).toContain('data:text/html,<table');
    expect(body).not.toMatch(/master holds no render door/);
  });

  it('each picture carries its caption: the page and the viewport by device class, no pixel widths (ISS-2287 c14, REQ-135 BC-9)', async () => {
    const body = (await getGuide('room-reply'))?.body ?? '';
    const caption = body.split('\n').find((l) => /\bcaption\b/i.test(l)) ?? '';
    expect(caption).toMatch(/\bpage\b/);
    expect(caption).toMatch(/phone, tablet or desktop/);
    expect(caption).toMatch(/at most three short lines/);
    expect(caption).toMatch(/pixel widths?/);
    expect(caption).toMatch(/master/);
  });

  it("the agent's own draft check keeps naming its session tools", () => {
    const flags = draftFacts({
      text: J11.screen,
      operations: false,
      previous: null,
      now: new Date(),
      roles: [],
      keyPrefixes: [],
      pictures: [],
    }).flags.join();
    expect(flags).toMatch(/support\.look/);
    expect(flags).not.toMatch(/forge-runner box/);
  });
});

// biome-ignore format: the planted Vietnamese stays on the one line the language directive covers
const J30 = { bare: ['Đề xuất: 1', 'Đề xuất: 1.', 'Recommend: 1', 'Recommendation: 1', 'Đề xuất: Thứ Sáu', 'Em chọn 1', 'I recommend 1.'], reasoned: ['Đề xuất: 1 vì bảng giá xong.', 'I recommend 1: the list is ready.', 'Đề xuất 1 vì máy đã rảnh.', 'Recommend: 1 because it can be undone.', 'I recommend 1 - it can be undone.', 'Đề xuất: 1a, 2b vì tối không ai làm.'], two: '1. Bản nào?\na) Mới - phải map lại\nb) Cũ - thiếu dòng\n2. Khi nào?\na) Ngay - khóa một lúc\nb) Tối nay - dữ liệu muộn\nĐề xuất: 1a, 2b vì tối không ai làm.\nTrả lời: 1a 2b', leads: ['Cảm ơn anh đã báo lỗi này.', 'Cảm ơn mọi người đã sửa giúp.', 'Thanks for the broken page report.', 'Thank you for the screenshots you sent.', 'Thanks everyone for the finished drafts.', 'Em nhận được tin nhắn của anh rồi ạ.', 'Báo cáo tuần này gồm ba phần chính.', 'I received your message.', 'This update has three parts.'], outcome: 'Trang thanh toán đã chạy lại trên dev.', kept: ['Lỗi thanh toán đã sửa xong trên dev.', 'The broken page report is fixed on dev.', 'Thanks to the new cache, exports now finish in 2 seconds.', 'Cảm ơn anh đã chờ, bản sửa đã lên dev.', 'Khách đã nhận được hàng hôm nay.', 'The export has three new columns on dev.'] } as const; // i18n-allow: planted Vietnamese replies, the J30 judge's among them

describe('a recommendation states its reason in every spelling, colon or not (ISS-2318 c2, J30)', () => {
  it.each(J30.bare)('names %s, a recommending line with no reason', (rec) => {
    expect(rules(block('Remap or wait?', rec))).toEqual(['ROOM_REPLY_NO_REASON']);
  });

  it.each(J30.reasoned)('passes %s, a recommendation with its reason', (rec) => {
    expect(rules(block('Remap or wait?', rec))).not.toContain('ROOM_REPLY_NO_REASON');
  });

  it('a block of two numbered questions answered 1a 2b is no long reply, with no head line above it', () => {
    expect(rules(J30.two)).toEqual([]);
  });
});

describe('thanks, a receipt or the post’s own contents is no outcome, whatever word it holds (ISS-2318 c3, J30)', () => {
  it.each(J30.leads)('names %s above the outcome', (lead) => {
    expect(rules(`${lead}\n${J30.outcome}`)).toEqual(['ROOM_REPLY_OUTCOME_NOT_FIRST']);
  });

  it.each(J30.kept)('passes a first line that states the outcome: %s', (first) => {
    expect(rules(`${first}\nTry it again.`)).toEqual([]);
  });
});

// biome-ignore format: the planted Vietnamese stays on the one line the language directive covers
const J33 = { bare: ['Đề xuất: 1, ngay', 'Đề xuất: 1 - Ngay', 'Đề xuất: 1 (ngay)', 'Recommend: 1, now', 'I recommend 1 - Remap', 'Đề xuất 1: remap, minutes'], reasoned: ['Đề xuất: 1, máy đang rảnh tối nay.', 'I recommend 1 (it can be undone).'], receipts: ['Đã nhận được tin của anh ạ.', 'Em đã nhận được yêu cầu của chị rồi ạ.', 'Tin nhắn của anh em đã nhận được rồi ạ.', 'Dạ em hiểu rồi ạ.', 'Your message was received.', 'Your request has been received.', 'Got it.', 'Noted, thanks.', 'We have received your request.', 'Mình nhận được ảnh rồi nhé.'], contents: ['Nội dung chính gồm ba phần.', 'Bài này được chia làm hai phần.', 'Sau đây là tóm tắt hôm nay.', 'This report is split into three parts.', 'This update comes in two parts.', 'This is a quick summary of today.', 'Dưới đây là báo cáo tuần.', 'Here is today’s summary.'], topics: ['Về lỗi in hóa đơn hôm qua.', 'Liên quan đến đơn hàng của chị.', 'About yesterday’s invoice printing error.', 'Regarding the export.', 'Còn về chuyện máy in.', 'As for the printer issue.'], courtesies: ['Em rất vui được hỗ trợ anh.', 'Rất vui được giúp chị ạ.', 'Hân hạnh được phục vụ anh.', 'Happy to help.', 'Glad to help with this!', 'It is a pleasure to help you.', 'We are happy to assist.', 'Rất hân hạnh được hỗ trợ chị.', 'My pleasure.'], kept: ['Your order left the store at noon.', 'The driver brought the parcel at 9.', 'Your refund was sent this morning.', 'About 20 orders failed overnight.', 'Đơn của chị đã được giao lúc 9 giờ.', 'Về cơ bản bản sửa đã lên dev.', 'Khách đã nhận được tin nhắn xác nhận.', 'Em đã sửa lỗi in hóa đơn.', 'Hóa đơn hôm qua đã in lại xong.', 'Em đã nhận tiền hoàn của khách.', 'We received the payment at 10.', 'The parcel arrived at 3pm.'] } as const; // i18n-allow: planted Vietnamese replies, the J33 judge's and steward's among them

describe('a recommendation that only names the pick again gives no reason (ISS-2318 c2, J33)', () => {
  it.each(J33.bare)('names %s, a pick restated as its reason', (rec) => {
    expect(rules(block('Remap or wait?', rec))).toEqual(['ROOM_REPLY_NO_REASON']);
  });

  it.each(J33.reasoned)('passes %s, a reason after the pick', (rec) => {
    expect(rules(block('Remap or wait?', rec))).not.toContain('ROOM_REPLY_NO_REASON');
  });
});

describe('a receipt, the post’s contents, a topic or a courtesy is no outcome, in either language (ISS-2318 c3, J33)', () => {
  it.each([...J33.receipts, ...J33.contents, ...J33.topics, ...J33.courtesies])(
    'names %s above the outcome',
    (lead) => {
      expect(rules(`${lead}\n${J30.outcome}`)).toEqual(['ROOM_REPLY_OUTCOME_NOT_FIRST']);
    },
  );

  it.each(J33.kept)('passes a first line that states the outcome: %s', (first) => {
    expect(rules(`${first}\nTry it again.`)).toEqual([]);
  });
});
