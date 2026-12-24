// @direct-test-of packages/core/src/support/receiver-budget.ts
import { describe, expect, it } from 'vitest';
import {
  ASKS_MAX_BYTES,
  CHANGES_SECTIONS_MAX_BYTES,
  DECISIONS_MAX_BYTES,
  POINTS_MAX_BYTES,
  sectionCaps,
  TURNS_MAX_BYTES,
} from './receiver-budget.js';

const sum = (c: ReturnType<typeof sectionCaps>) => c.points + c.asks + c.decisions + c.turns;

describe('what a receiver turn carries besides the messages to place', () => {
  it('a snapshot keeps its four whole caps', () => {
    expect(sectionCaps(false, 1)).toEqual({
      points: POINTS_MAX_BYTES,
      asks: ASKS_MAX_BYTES,
      decisions: DECISIONS_MAX_BYTES,
      turns: TURNS_MAX_BYTES,
    });
  });

  it('a changes-only turn of one thread stays inside the stated bound (red before: 34 000 bytes of sections)', () => {
    expect(sum(sectionCaps(true, 1))).toBeLessThanOrEqual(CHANGES_SECTIONS_MAX_BYTES);
  });

  it('the bound is shared by the threads of one turn, and every section keeps a readable floor', () => {
    const four = sectionCaps(true, 4);
    expect(sum(four)).toBeLessThanOrEqual(CHANGES_SECTIONS_MAX_BYTES / 4 + 4 * 600);
    for (const cap of Object.values(four)) expect(cap).toBeGreaterThanOrEqual(600);
  });
});
