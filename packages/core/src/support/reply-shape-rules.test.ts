// @direct-test-of packages/core/src/support/reply-shape.ts

import { describe, expect, it } from 'vitest';
import { DIRECT_NUDGE, NUDGE } from '../masters/pass-order.js';
import { draftFacts } from './draft-check.js';
import { operationsBrief } from './ops-prompt.js';
import { supportBrief } from './prompt.js';
import { REPLAYED } from './reply-shape.fixture.js';
import { ROOM_REPLY_SHAPE, roomReplyMaxLines, shapeFindingsIn } from './reply-shape.js';

const rules = (text: string, max?: number) => shapeFindingsIn(text, max).map((f) => f.rule);

const block = (head: string, rec = 'I recommend 1: it can be reverted.') =>
  `${head}\n1) Remap - minutes, reversible\n2) Wait - nothing changes\n${rec}`;

describe('a question to a person is one block, and each break names its rule (ISS-2318 c2, REQ-112 BC-2)', () => {
  it('a context paragraph on the question line is background above the question', () => {
    expect(rules(block('The supplier changed the file last week. Remap or wait?'))).toEqual([
      'ROOM_REPLY_BACKGROUND_FIRST',
    ]);
    expect(rules(block('Remap or wait?'))).toEqual([]);
  });

  it('a recommendation gives its reason', () => {
    expect(rules(block('Remap or wait?', 'I recommend 1.'))).toEqual(['ROOM_REPLY_NO_REASON']);
    expect(rules(block('Remap hay chờ?', 'Đề xuất: 1 vì hoàn tác được.'))).toEqual([]); // i18n-allow: the block in the room's language
  });

  it('each option that is not recommended says its cost', () => {
    expect(
      rules('Remap or wait?\n1) Remap - minutes\n2) Wait\nI recommend 1: it can be reverted.'),
    ).toEqual(['ROOM_REPLY_OPTION_NO_COST']);
    expect(
      rules('Remap or wait?\n1) Remap\n2) Wait - a day\nI recommend 1: it can be reverted.'),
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
    ];
    expect(rules(two.join('\n'))).not.toContain('ROOM_REPLY_NO_ANSWER_SHAPE');
    expect(rules(two.join('\n').replace('1a 2b', 'the first then the second'))).toContain(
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
  it.each([
    'Chào anh Chương,\nBản sửa đã chạy.', // i18n-allow: a greeting above the outcome
    'I checked the logs and the queue.\nThe export works.',
    'Em đã kiểm tra lại toàn bộ đơn hàng.\nĐơn đã lưu.', // i18n-allow: a narration above the outcome
  ])('names a first line that is no outcome: %s', (text) => {
    expect(rules(text)).toEqual(['ROOM_REPLY_OUTCOME_NOT_FIRST']);
  });

  it.each([
    'Dạ đã sửa xong.\nAnh thử lại giúp em.', // i18n-allow: an outcome after a polite particle
    'I checked the export: it works now.',
  ])('passes a first line that says the outcome: %s', (text) => {
    expect(rules(text)).toEqual([]);
  });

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
