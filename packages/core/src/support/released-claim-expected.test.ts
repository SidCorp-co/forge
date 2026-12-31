// @direct-test-of packages/core/src/support/released-claim.ts

import { describe, expect, it } from 'vitest';
import { releasedClaimsIn } from './released-claim.js';

// biome-ignore format: the planted sentences stay on the one line the language directive covers
const [EXPECTED, PROMISE, PROMISE_2, BLOCK, DONE, FINISHED, AFTER_APPROVAL, AFTER_RELEASE] = ['Dự kiến lên bản thật trong hôm nay, sau bản 0.85.0 đang triển khai', 'duyệt xong em triển khai và kiểm trên production, báo lại ở đây', 'duyệt xong em phát hành và kiểm lại trên production', 'Duyệt bản này?\n1) Duyệt - lên production, người dùng không thấy gì khác\n2) Chờ - giữ bản cũ\nĐề xuất 1 vì đã kiểm.', 'đã phát hành', 'triển khai xong trên production', 'Anh duyệt xong rồi nên em đã triển khai trên production', 'Lên production sau bản 0.85.0.'] as const; // i18n-allow: FB-1324, FB-1545 and FB-1371 plants
// biome-ignore format: the planted sentences stay on the one line the language directive covers
const [APPROVE, APPROVE_LINKED, APPROVE_POLITE, CLAIM_THEN_ASK] = ['Anh duyệt bản 0.39.1 lên production không?', 'Anh duyệt [bản 0.39.1](https://forge-dev.sidcorp.co/projects/sid-sso/releases/0.39.1) lên production không?', 'Anh duyệt giúp em bản 0.39.1 lên production nhé?', 'Bản 0.39.1 đã lên production, anh duyệt không?'] as const; // i18n-allow: FB-1859 plants

describe('an expectation, a promise or an option is no released claim (ISS-2287 c18-c21, c45, c54)', () => {
  it.each([
    EXPECTED,
    'Expected on production today, after 0.85.0 which is deploying now.',
    PROMISE,
    PROMISE_2,
    'After you approve I deploy it and it is live on production.',
    BLOCK,
    'It goes to production after 0.85.0.',
    AFTER_RELEASE,
    APPROVE,
    APPROVE_LINKED,
    APPROVE_POLITE,
    'Do you approve 0.39.1 for production?',
    'Do you approve 0.39.1 being deployed to production?',
    'The new version is being deployed to production now.',
    'The new version is being released.',
  ])('reads no claim in %s', (text) => {
    expect(releasedClaimsIn(text as string)).toEqual([]);
  });

  it.each([
    DONE,
    'The fix is released.',
    FINISHED,
    AFTER_APPROVAL,
    'Once you approve I deploy the next one, and this fix is already live on production.',
    CLAIM_THEN_ASK,
    'The fix is released, do you approve the next one?',
    'Is 0.39.1 approved, as it is live on production?',
    'Released to production, approve?',
  ])('still reads the claim in %s', (text) => {
    expect(releasedClaimsIn(text as string)).toHaveLength(1);
  });
});
