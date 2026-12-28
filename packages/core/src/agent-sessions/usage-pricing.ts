const PRICING: Record<
  string,
  { input: number; output: number; cacheRead?: number; cacheCreation?: number }
> = {
  // Fable/Mythos tier
  'claude-fable-5-2': { input: 8.0, output: 40.0, cacheRead: 0.2 },
  'claude-mythos-5-2': { input: 8.0, output: 40.0, cacheRead: 0.2 },
  'claude-fable-5-1': { input: 10.0, output: 50.0 },
  'claude-mythos-5-1': { input: 10.0, output: 50.0 },
  'claude-fable-5': { input: 10.0, output: 50.0 },
  'claude-mythos-5': { input: 10.0, output: 50.0 },
  'claude-mythos-preview': { input: 10.0, output: 50.0 },
  'claude-opus-5-6': { input: 4.0, output: 20.0, cacheRead: 0.2 },
  'claude-opus-5-5': { input: 4.0, output: 20.0, cacheRead: 0.2 },
  'claude-opus-5': { input: 5.0, output: 25.0 },
  // Opus 4.5+ ($5/$25 since the 4.5 launch repricing)
  'claude-opus-4-8': { input: 5.0, output: 25.0 },
  'claude-opus-4-7': { input: 5.0, output: 25.0 },
  'claude-opus-4-6': { input: 5.0, output: 25.0 },
  'claude-opus-4-5': { input: 5.0, output: 25.0 },
  // Opus 4.0/4.1 + Opus 3 (legacy $15/$75)
  'claude-opus-4-1': { input: 15.0, output: 75.0, cacheRead: 1.5, cacheCreation: 18.75 },
  'claude-opus-4': { input: 15.0, output: 75.0, cacheRead: 1.5, cacheCreation: 18.75 },
  'claude-3-opus': { input: 15.0, output: 75.0, cacheRead: 1.5, cacheCreation: 18.75 },
  'claude-sonnet-5-6': { input: 2.0, output: 10.0, cacheRead: 0.1 },
  'claude-sonnet-5-5': { input: 2.0, output: 10.0, cacheRead: 0.1 },
  'claude-sonnet-5': { input: 2.0, output: 10.0 },
  // Sonnet family ($3/$15 across 3.5 → 4.6)
  'claude-sonnet-4-6': { input: 3.0, output: 15.0, cacheRead: 0.3, cacheCreation: 3.75 },
  'claude-sonnet-4-5': { input: 3.0, output: 15.0, cacheRead: 0.3, cacheCreation: 3.75 },
  'claude-sonnet-4': { input: 3.0, output: 15.0, cacheRead: 0.3, cacheCreation: 3.75 },
  'claude-3-5-sonnet': { input: 3.0, output: 15.0, cacheRead: 0.3, cacheCreation: 3.75 },
  'claude-3-7-sonnet': { input: 3.0, output: 15.0, cacheRead: 0.3, cacheCreation: 3.75 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
  // Haiku (5.5 is the up-to-100K-prompt rate)
  'claude-haiku-4-5': { input: 1.0, output: 5.0 },
  'claude-3-5-haiku': { input: 0.8, output: 4.0, cacheRead: 0.08, cacheCreation: 1.0 },
};

// Longest key first; a key matches unless another minor version follows (opus-5-6 is not opus-5).
const PRICING_ENTRIES = Object.entries(PRICING).sort((a, b) => b[0].length - a[0].length);

const MINOR_VERSION_AFTER = /^-\d{1,2}(?!\d)/;

function matchesKey(normalised: string, key: string): boolean {
  let from = 0;
  for (;;) {
    const at = normalised.indexOf(key, from);
    if (at < 0) return false;
    if (!MINOR_VERSION_AFTER.test(normalised.slice(at + key.length))) return true;
    from = at + 1;
  }
}

function lookupPricing(model: string): {
  input: number;
  output: number;
  cacheRead: number;
  cacheCreation: number;
} | null {
  const normalised = model.toLowerCase();
  for (const [key, val] of PRICING_ENTRIES) {
    if (matchesKey(normalised, key)) {
      return {
        input: val.input,
        output: val.output,
        cacheRead: val.cacheRead ?? val.input * 0.1,
        cacheCreation: val.cacheCreation ?? val.input * 1.25,
      };
    }
  }
  return null;
}

export function isModelPriced(model: string): boolean {
  return lookupPricing(model) !== null;
}

export function estimateCost(
  model: string,
  tokens: {
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens?: number;
    cacheCreationTokens?: number;
  },
): number {
  const p = lookupPricing(model);
  if (!p) return 0;
  const cost =
    (tokens.inputTokens * p.input) / 1_000_000 +
    (tokens.outputTokens * p.output) / 1_000_000 +
    ((tokens.cacheReadTokens ?? 0) * p.cacheRead) / 1_000_000 +
    ((tokens.cacheCreationTokens ?? 0) * p.cacheCreation) / 1_000_000;
  return Math.round(cost * 100_000) / 100_000;
}
