import type { BaselineReadiness, RequirementDedupCheck } from '@forge/contracts/requirements';
import { baselineDedup } from './rules.js';

/**
 * The baseline's record: the dedup read (`baselineDedup`) and, where the agree let a criterion
 * through that cannot be checked on the running product, that flag with its why (REQ-67 BC-1). An
 * agree that finds none records exactly what it did before.
 */
export function baselineReadiness(
  dedup: RequirementDedupCheck,
  unchecked: readonly { code: string; why: string }[],
): BaselineReadiness | null {
  const base = baselineDedup(dedup);
  if (unchecked.length === 0) return base;
  const flag = unchecked.map((c) => ({ code: c.code, why: c.why }));
  return base
    ? { ...base, unchecked: flag }
    : { gate: 'off', suggestionId: null, ready: false, failed: [], dedup, unchecked: flag };
}
