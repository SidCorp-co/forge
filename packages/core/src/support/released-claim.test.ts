import { describe, expect, it } from 'vitest';
import { releasedClaimsIn } from './released-claim.js';

describe('releasedClaimsIn (ISS-2088)', () => {
  it.each([
    'v0.124.0 released',
    'The fix has been released to production.',
    'Judged on staging; the print fix is on production.',
    'It is live now, so check your order.',
    'bản sửa đã được triển khai', // i18n-allow: the Vietnamese claim being read
  ])('reads %s as a claim', (text) => {
    expect(releasedClaimsIn(text)).toHaveLength(1);
  });

  it.each([
    'It landed and is not released yet.',
    'The fix will be released once Roto approves.',
    "It isn't live yet",
    'It is live on staging.',
    'It was deployed to preview this morning.',
    'bản sửa chưa được triển khai', // i18n-allow: the Vietnamese denial being read
    'I have not checked whether it is released.',
    'Landed at 3971924c4 and waiting for its release.',
  ])('reads no claim in %s', (text) => {
    expect(releasedClaimsIn(text, ['preview'])).toEqual([]);
  });

  it('reads the claim alone where another clause names a different state', () => {
    expect(releasedClaimsIn('ISS-5 is released; ISS-6 is not released yet.')).toEqual([
      'ISS-5 is released',
    ]);
  });
});
