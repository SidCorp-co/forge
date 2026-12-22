import { describe, expect, it } from 'vitest';
import { nextRunFor } from './cron.js';

describe('nextRunFor with an interval factor (ISS-2047)', () => {
  const from = new Date('2026-12-23T10:30:00Z');

  it('takes the next slot as written at a factor of 1', () => {
    expect(nextRunFor('0 * * * *', from, 'UTC')?.toISOString()).toBe('2026-12-23T11:00:00.000Z');
    expect(nextRunFor('0 * * * *', from, 'UTC', 1)?.toISOString()).toBe('2026-12-23T11:00:00.000Z');
  });

  it('takes the factor-th slot, so an hourly cron at 4 runs every fourth hour', () => {
    expect(nextRunFor('0 * * * *', from, 'UTC', 2)?.toISOString()).toBe('2026-12-23T12:00:00.000Z');
    expect(nextRunFor('0 * * * *', from, 'UTC', 4)?.toISOString()).toBe('2026-12-23T14:00:00.000Z');
  });
});
