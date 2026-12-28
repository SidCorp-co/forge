import { describe, expect, it } from 'vitest';
import { estimateCost, isModelPriced } from './usage-pricing.js';

// Prices: the claude-api skill's Current Models table (cached 2026-12-10). Cache reads: opus-5-6, opus-5-5
// and fable-5-2 $0.20, sonnet-5-6 and sonnet-5-5 $0.10; the table holds no cache-write rate, so 1.25x input.
// Haiku 5.5 is $0.10/$0.50 up to 100K prompt tokens ($0.50/$2.50 beyond, not modelled).
const MTOK = { inputTokens: 1_000_000, outputTokens: 1_000_000 };

describe('usage pricing: the claude-api skill table, per model id', () => {
  it.each([
    ['claude-opus-5-6', 24],
    ['claude-opus-5-5', 24],
    ['claude-opus-5', 30],
    ['claude-sonnet-5-6', 12],
    ['claude-sonnet-5-5', 12],
    ['claude-sonnet-5', 12],
    ['claude-haiku-5-5', 0.6],
    ['claude-fable-5-2', 48],
    ['claude-fable-5-1', 60],
    ['claude-fable-5', 60],
    ['claude-mythos-5-2', 48],
    ['claude-opus-4-8', 30],
    ['claude-opus-4-1', 90],
    ['claude-opus-4-20250514', 90],
    ['claude-sonnet-4-6', 18],
    ['claude-sonnet-4-5-20250929', 18],
    ['claude-haiku-4-5-20251001', 6],
  ])('%s costs %d USD for 1M in + 1M out', (model, usd) => {
    expect(isModelPriced(model)).toBe(true);
    expect(estimateCost(model, MTOK)).toBeCloseTo(usd, 5);
  });

  it('prices cache reads at the table rate where it names one, else 0.1x input', () => {
    const t = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 1_000_000 };
    expect(estimateCost('claude-opus-5-6', t)).toBeCloseTo(0.2, 5);
    expect(estimateCost('claude-opus-5-5', t)).toBeCloseTo(0.2, 5);
    expect(estimateCost('claude-sonnet-5-6', t)).toBeCloseTo(0.1, 5);
    expect(estimateCost('claude-sonnet-5-5', t)).toBeCloseTo(0.1, 5);
    expect(estimateCost('claude-fable-5-2', t)).toBeCloseTo(0.2, 5);
    expect(estimateCost('claude-opus-5', t)).toBeCloseTo(0.5, 5);
  });

  it('a model the table does not hold is unpriced, never a neighbour minor version price', () => {
    for (const model of [
      'claude-opus-5-7',
      'claude-sonnet-5-7',
      'claude-haiku-5-6',
      'claude-fable-5-3',
    ]) {
      expect(isModelPriced(model)).toBe(false);
    }
    expect(isModelPriced('totally-unknown')).toBe(false);
  });
});
