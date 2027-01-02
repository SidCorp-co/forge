import { describe, expect, it } from 'vitest';
import { readWord } from './names-the-act.js';

// ISS-2418 c4 (1204's judge): each phrase below was recorded as production approval at 0.4.0-dev.1204.
describe('a word on a held act is a yes only where it assents, failing closed', () => {
  it.each([
    ['production có chậm không', 'question'], // i18n-allow: the Vietnamese text under test
    ['is production down', 'question'],
    ['sao production lỗi vậy', 'question'], // i18n-allow: the Vietnamese text under test
    ['production có đang chạy không ạ', 'question'], // i18n-allow: the Vietnamese text under test
    ['is production slow?', 'question'],
    ['ok?', 'question'],
    ['được không', 'question'], // i18n-allow: the Vietnamese text under test
    ['production chậm quá', 'not_a_yes'], // i18n-allow: the Vietnamese text under test
    ['production is slow', 'not_a_yes'],
    ['production is ok now', 'not_a_yes'],
    ['đừng đổi gì trên production nhé', 'not_a_yes'], // i18n-allow: the Vietnamese text under test
    ['đừng đụng production, tôi chưa đồng ý', 'not_a_yes'], // i18n-allow: the Vietnamese text under test
    ['no, do not change production yet', 'not_a_yes'],
    ["no, don't change production yet", 'not_a_yes'],
    ['không đồng ý restart', 'not_a_yes'], // i18n-allow: the Vietnamese text under test
    ['khoan, chưa restart', 'not_a_yes'], // i18n-allow: the Vietnamese text under test
    ['wait, hold the restart', 'not_a_yes'],
    ['', 'not_a_yes'],
  ] as const)('%j reads %s', (text, reading) => {
    expect(readWord(text)).toBe(reading);
  });

  it.each([
    'ok, làm đi', // i18n-allow: the Vietnamese text under test
    'đồng ý restart', // i18n-allow: the Vietnamese text under test
    'Đồng ý restart rke2 nhé', // i18n-allow: the Vietnamese text under test
    'yes, go ahead and scale it',
    'ok cập nhật testing profile prod', // i18n-allow: the Vietnamese text under test
  ])('%j reads yes', (text) => {
    expect(readWord(text)).toBe('yes');
  });
});
