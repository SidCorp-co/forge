// What a stored row shows when it is read: the order screen applied again at read time (ISS-1847,
// BC-8), so a row stored before a rule existed is served masked. One function for a session line
// (text), a command and a grant (objects): `secretValueIn`, the screen an order's params get.

import { isServerSecretReference } from '@forge/contracts/servers';
import { keyCredentialRule } from './credential-rules.js';
import { secretValueIn } from './rules.js';
import { screenText } from './screen-text.js';
import { isSecretParamName } from './secret-names.js';

/**
 * What a session records is host output and typed lines, verbatim, so it is masked, never refused:
 * the agent cannot rewrite what a shell printed, and a refused entry would drop the history (a
 * refused line report would leave its line running until the lease closes it failed). The masking
 * is the order screen (`secretValueIn`, the one function an order's params and notes get): a line
 * it flags is replaced by a marker naming the rule, and a text it flags only across lines is
 * replaced whole.
 */
export function maskedByOrderRules(text: string): string {
  const mark = (rule: string) => `[Filtered: ${rule}]`;
  const lines = text.split('\n').map((line) => {
    const hit = line.trim() ? secretValueIn(line) : null;
    return hit ? mark(hit.rule) : line;
  });
  const masked = lines.join('\n');
  const across = secretValueIn(masked);
  return across ? mark(across.rule) : masked;
}

/**
 * A stored object as it is served: every string masked as a session line is, a key the screen
 * flags printed as `<key #n>`, and the literal under a secret-named key replaced by a marker.
 */
export function maskedObject<T>(value: T): T {
  if (typeof value === 'string') return maskedByOrderRules(value) as T;
  if (Array.isArray(value)) return value.map(maskedObject) as T;
  if (value === null || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [n, [k, inner]] of Object.entries(value).entries()) {
    const flagged = keyCredentialRule(k);
    // the name as the screens read it: `DB_PASS<ZWSP>WORD` is DB_PASSWORD
    const name = screenText(k);
    const named =
      typeof inner === 'string' &&
      isSecretParamName(name) &&
      !isServerSecretReference(inner) &&
      !(/_(?:file|path)$/i.test(name) && /^\.?\//.test(inner));
    out[flagged ? `<key #${n}>` : k] = named ? '[Filtered: secret-named key]' : maskedObject(inner);
  }
  return out as T;
}
