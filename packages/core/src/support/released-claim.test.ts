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

  // biome-ignore format: the planted sentences stay on the lines their directives cover
  const NOT_CLAIMED = [
    'Dự kiến lên bản thật trong hôm nay, sau bản 0.85.0 đang triển khai', // i18n-allow: FB-1324's expected time
    'Expected on production today, after 0.85.0 which is deploying now.',
    'duyệt xong em triển khai và kiểm trên production, báo lại ở đây', // i18n-allow: FB-1545's promise
    'duyệt xong em phát hành và kiểm lại trên production', // i18n-allow: FB-1371's promise
    'After you approve I deploy it and it is live on production.',
    'Duyệt bản này?\n1) Duyệt - lên production, người dùng không thấy gì khác\n2) Chờ - giữ bản cũ\nĐề xuất 1 vì đã kiểm.', // i18n-allow: FB-1324's approver block
  ];
  it.each(NOT_CLAIMED)('reads no claim in an expectation or a promise: %s', (text) => {
    expect(releasedClaimsIn(text)).toEqual([]);
  });

  // biome-ignore format: the planted sentences stay on the lines their directives cover
  const STILL_CLAIMED = [
    'đã phát hành', // i18n-allow: the claim being read
    'The fix is released.',
    'triển khai xong trên production', // i18n-allow: a finished rollout is a claim
    'Anh duyệt xong rồi nên em đã triển khai trên production', // i18n-allow: approval then a finished rollout
  ];
  it.each(STILL_CLAIMED)('still reads the claim in %s', (text) => {
    expect(releasedClaimsIn(text)).toHaveLength(1);
  });

  it('reads the claim alone where another clause names a different state', () => {
    expect(releasedClaimsIn('ISS-5 is released; ISS-6 is not released yet.')).toEqual([
      'ISS-5 is released',
    ]);
  });
});
