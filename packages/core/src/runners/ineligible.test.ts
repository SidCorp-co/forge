// @direct-test-of packages/core/src/runners/ineligible.ts
import { describe, expect, it } from 'vitest';
import { limitEndOfEveryBuilder, type RunnerLivenessRow } from './ineligible.js';

const now = new Date('2026-12-26T10:00:00Z');
const at = (min: number) => new Date(now.getTime() + min * 60_000);
const box = (over: Partial<RunnerLivenessRow> = {}): RunnerLivenessRow => ({
  deviceName: 'box-a',
  status: 'online',
  lastSeenAt: at(-0.2),
  limitReason: null,
  rateLimitedUntil: null,
  limitPrintedResetAt: null,
  quarantinedUntil: null,
  provisionStatus: 'ready',
  deviceDisabledAt: null,
  deviceAgentVersion: '9.0.0',
  ...over,
});
const limited = (min: number, name = 'box-a') =>
  box({ deviceName: name, limitReason: 'usage', rateLimitedUntil: at(min) });

describe('an account usage limit holds every builder (ISS-2094 c9)', () => {
  it('names the earliest recorded end while every builder is limited', () => {
    expect(limitEndOfEveryBuilder([limited(90), limited(30, 'box-b')], now)).toEqual(at(30));
  });

  it('holds nothing at the recorded end: detection resumes with no one acting', () => {
    expect(limitEndOfEveryBuilder([limited(30)], at(30))).toBeNull();
  });

  it('holds nothing where one eligible builder is free', () => {
    expect(limitEndOfEveryBuilder([limited(90), box({ deviceName: 'box-b' })], now)).toBeNull();
  });

  it('leaves a retired box out, and holds nothing with no builder or none limited', () => {
    expect(limitEndOfEveryBuilder([limited(60), box({ status: 'draining' })], now)).toEqual(
      at(60),
    );
    expect(limitEndOfEveryBuilder([], now)).toBeNull();
    expect(limitEndOfEveryBuilder([box({ status: 'offline' })], now)).toBeNull();
  });
});
