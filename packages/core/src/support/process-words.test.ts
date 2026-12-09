// @direct-test-of packages/core/src/support/process-words.ts
// @direct-test-of packages/core/src/support/reply-patterns.ts
// ISS-1561 6a: the words of our process are refused by name in a users' room and counted by the daily
// rule from the same pattern. The two replies are synthetic, in the wording the Suport-HRM replies took.
import { describe, expect, it } from 'vitest';
import { processWordIn } from './process-words.js';
import { LEDGER_PATTERN } from './reply-patterns.js';

const PLANTED = [
  'Em đã hỏi master, bản ghi cho thấy phiên chạy đã landing nhánh fix/hrm-12 và commit đã lên.', // i18n-allow: a synthetic reply in the words being policed
  'Sổ phát hành ghi nhận verdict đạt, em sẽ báo lại anh nhé.', // i18n-allow: a synthetic reply in the words being policed
];

describe('the words of our process in a users’ room (ISS-1561)', () => {
  it.each(PLANTED)('names a process word in %j', (text) => {
    expect(
      processWordIn(text),
      'PROCESS_WORD: the reply holds a word of our process',
    ).not.toBeNull();
  });

  it.each([
    'Dự án đang đặt chỉ xây một việc một lúc, anh chọn giúp em.', // i18n-allow: the SidCRM reply, planted (ISS-1709)
    'Giới hạn builder hiện là 1, anh muốn nâng lên không?', // i18n-allow: the SidCRM reply, planted (ISS-1709)
    'The builder limit is one at a time.',
  ])('names the delivery setting in %j (ISS-1709)', (text) => {
    expect(processWordIn(text)).not.toBeNull();
  });

  it.each(PLANTED)('is counted by the daily rule from the same words: %j', (text) => {
    expect(new RegExp(LEDGER_PATTERN, 'i').test(text)).toBe(true);
  });

  it.each([
    'Tab Master CRM đã có dữ liệu mới, anh mở lại giúp em ạ.', // i18n-allow: a plain reply that passes
    'Chi nhánh Hà Nội đã nhận đơn, anh kiểm tra lại giúp em.', // i18n-allow: a plain reply that passes
    'Đã sửa xong lỗi, anh bấm Đồng bộ lại là thấy.', // i18n-allow: a plain reply that passes
  ])('lets %j through', (text) => {
    expect(processWordIn(text)).toBeNull();
  });
});
