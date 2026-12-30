import { describe, expect, it } from 'vitest';
import { passingClaimIn } from './passing-claim.js';

describe('passingClaimIn (ISS-2093 c14)', () => {
  it.each([
    ['All criteria pass; this issue is ready to release.', 'pass'],
    ['Criteria 1-3 met on the served build.', 'Criteria 1-3 met'],
    ['Landed and green.', 'green'],
    ['Đã đạt tất cả tiêu chí.', 'đạt'], // i18n-allow: the Vietnamese claim being read
  ])('reads %s as a passing claim', (text, words) => {
    expect(passingClaimIn(text)).toBe(words);
  });

  it.each([
    'Criterion 1 is unrun; it is judged after the release.',
    'It is not ready yet.',
    "Criterion 2 hasn't passed.",
    'Is it ready?',
    'I pass it to the judge.',
    'Chưa đạt tiêu chí 2.', // i18n-allow: the Vietnamese denial being read
  ])('reads no passing claim in %s', (text) => {
    expect(passingClaimIn(text)).toBeNull();
  });
});
