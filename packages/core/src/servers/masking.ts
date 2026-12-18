// What a stored row shows when it is read: the order screen applied again at read time (ISS-1847,
// BC-8), so a row stored before a rule existed is served masked. One function for a session line
// (text), a command and a grant (objects): `secretValueIn`, the screen an order's params get.

import { outputRuleOf } from './output-mask.js';
import { screenText } from './screen-text.js';

/**
 * What a session records is host output and typed lines, verbatim, so it is masked, never refused:
 * the agent cannot rewrite what a shell printed, and a refused entry would drop the history (a
 * refused line report would leave its line running until the lease closes it failed). The masking
 * reads STRUCTURE only (`output-mask.ts`): a line it flags is replaced by a marker naming the rule,
 * and a text it flags only across lines is replaced whole.
 */
export function maskedByOrderRules(text: string): string {
  const mark = (rule: string) => `[Filtered: ${rule}]`;
  const lines = text.split('\n').map((line) => {
    const rule = line.trim() ? outputRuleOf(line) : null;
    return rule ? mark(rule) : line;
  });
  const masked = lines.join('\n');
  const across = outputRuleOf(masked);
  return across ? mark(across) : masked;
}

/** A stored object as it is served: every string masked as a session line is, a key the screen flags printed as `<key #n>`. */
export function maskedObject<T>(value: T): T {
  if (typeof value === 'string') return maskedByOrderRules(value) as T;
  if (Array.isArray(value)) return value.map(maskedObject) as T;
  if (value === null || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [n, [k, inner]] of Object.entries(value).entries()) {
    out[outputRuleOf(screenText(k)) ? `<key #${n}>` : k] = maskedObject(inner);
  }
  return out as T;
}
