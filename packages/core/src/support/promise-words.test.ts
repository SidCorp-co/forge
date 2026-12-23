// @direct-test-of packages/core/src/support/promise-words.ts
import { describe, expect, it } from 'vitest';
import { laterDayPromised } from './promise-words.js';

// 09:00 on 23 December in Asia/Ho_Chi_Minh
const now = new Date('2026-12-23T02:00:00Z');
const read = (text: string) => laterDayPromised(text, now);

describe('a later day promised in words with nothing it waits on (ISS-2042 c2)', () => {
  it.each([
    ['em làm 24/12', '2026-12-24'], // i18n-allow: a Vietnamese promise as written
    ['em lam 24/12 cho ban', '2026-12-24'],
    ['Em làm việc này 24/12.', '2026-12-24'], // i18n-allow: a Vietnamese promise as written
    ['Em làm ngày mai.', '2026-12-24'], // i18n-allow: a Vietnamese promise as written
    ['Em sẽ gửi ngày 2/1 nhé', '2027-01-02'], // i18n-allow: a Vietnamese promise as written
    ['I will ship this tomorrow.', '2026-12-24'],
    ['Nothing blocks it; I will build it on 2026-12-26.', '2026-12-26'],
    ['Moved to 26/12.', '2026-12-26'],
  ])('flags %s', (text, day) => {
    expect(read(text)).toBe(day);
  });

  it.each([
    ['one that names what it waits on', 'Em làm 24/12 sau khi anh trả key.'], // i18n-allow: a Vietnamese promise as written
    ['one whose next sentence names it', 'Dời sang 26/12. Đang chờ anh duyệt.'], // i18n-allow: a Vietnamese promise as written
    ['one held for a named cause', 'I moved it to 2026-12-24 for the weekly account limit.'],
    ['a time today', 'em sửa hôm nay 23/12'], // i18n-allow: a Vietnamese promise as written
    ['a day gone by', 'em làm 22/12'], // i18n-allow: a Vietnamese promise as written
    ['a ratio', 'em làm 1/2 phần rồi'], // i18n-allow: a Vietnamese promise as written
    ['a date with no promise', 'The report covers 2026-12-26.'],
    ['a quoted line', '> em làm 24/12'], // i18n-allow: a Vietnamese promise as written
    ['a quoted phrase', 'The issue says "I will ship it tomorrow".'],
  ])('leaves alone %s', (_what, text) => {
    expect(read(text)).toBeNull();
  });
});
