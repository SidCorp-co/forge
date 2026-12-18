// What core does with text a HOST produced (an agent's reported result, before and after, a session's
// printed output), as opposed to an ORDER, which `order-shapes.ts` decides by allowlist (ISS-1889).
// No allowlist can exist for what a machine prints, so this is the one place that reads text for a
// credential. It reads STRUCTURE (a URL with userinfo, a private-key block, a provider's token
// prefix, a base64 key, one long random-looking token) and then hands the text to the project's
// shared secret scrubber (`@forge/observability`), which knows a plain-text `password: x`, an
// `Authorization: Bearer` header, a `PGPASSWORD=` assignment and a secret-named key (ISS-1847 BC-8,
// ISS-1889). It holds no word, language, client or variable-name table of its own, and a public key
// is no secret, so the scrubber leaves it readable.

import { containsSecret, scrubLogText } from '@forge/observability';
import { screenText } from './screen-text.js';

const STRUCTURE: readonly { rule: string; test: (v: string) => boolean }[] = [
  {
    rule: 'connection string with a password',
    test: (v) => /[a-z][a-z0-9+.-]*:\/\/[^\s/:@]*:[^\s/@]+@/i.test(v),
  },
  { rule: 'private key', test: (v) => /-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(v) },
  {
    rule: 'token prefix',
    test: (v) =>
      /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|sk-[A-Za-z0-9_-]{20,}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{10,}|whsec_[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{35}|npm_[A-Za-z0-9]{36}|shpat_[0-9a-f]{20,}|dop_v1_[0-9a-f]{20,}|SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|Bearer\s+[A-Za-z0-9._~+/-]{16,})/.test(
        v,
      ),
  },
  {
    rule: 'base64-encoded key',
    test: (v) => /(?:^|[^A-Za-z0-9])base64:[A-Za-z0-9+/_-]{8,}={0,2}/.test(v),
  },
  {
    rule: 'long random-looking value',
    test: (v) =>
      v.length >= 32 &&
      /^[A-Za-z0-9_+=-]+$/.test(v) &&
      !/^[0-9a-f]+$/i.test(v) &&
      /[a-z]/.test(v) &&
      /[A-Z]/.test(v) &&
      /[0-9]/.test(v),
  },
];

/** The structural rule a text breaks, or null; the scrubber is not asked. */
export function structuralRuleOf(raw: string): string | null {
  const text = screenText(raw);
  return STRUCTURE.find((r) => r.test(text))?.rule ?? null;
}

/** The rule a text breaks, or null: a structural one, else the shared scrubber's. The text is read as a screen reads it (invisible characters gone). */
export function outputRuleOf(raw: string): string | null {
  const structural = structuralRuleOf(raw);
  if (structural) return structural;
  const text = screenText(raw);
  return scrubLogText(text) !== text || containsSecret(text) ? 'credential' : null;
}
