import { describe, expect, it } from 'vitest';
import { privateDataIn } from './channel.js';

describe('privateDataIn: an ISO date and time is no phone number (ISS-2339, FB-1662)', () => {
  it.each([
    'Asked on 2026-12-27 23:07Z, still open.',
    'Asked at 2026-12-27T23:07:00Z.',
    'Asked at 2026-12-27T23:07:00.000Z.',
    'Window 2026-12-27 23:07 to 2026-12-28 01:00.',
  ])('passes %s', (text) => {
    expect(privateDataIn(text)).toBeNull();
  });

  it.each([
    'Call +84 912 345 678.',
    'Call 0912.345.678 tomorrow.',
    'Call 0912-345-678 on 2026-12-27.',
    'Call 0912-34-56-78 tomorrow.',
    'Call 2026-12-27-89 now.',
    'Call 0912-12-30 4567 now.',
  ])('still refuses the phone number in %s', (text) => {
    expect(privateDataIn(text)).toBe('a phone number');
  });
});
