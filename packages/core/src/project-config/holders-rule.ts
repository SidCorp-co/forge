import { secretSpans } from '@forge/observability';
import type { ConfigRefusal } from './rules.js';
import type { ProjectDocument } from './schema.js';

const PASSWORD_LIKE = /(?=\S*[a-z])(?=\S*\d)\S*[!#$%^&*+=?~]\S*/iu;

export function checkHolders(doc: Pick<ProjectDocument, 'holders'>): ConfigRefusal[] {
  const out: ConfigRefusal[] = [];
  (doc.holders ?? []).forEach((h, i) => {
    for (const field of ['who', 'what', 'ask'] as const) {
      const text = h[field];
      const span = secretSpans(text)[0];
      const read = span
        ? `a ${span.shape} value`
        : PASSWORD_LIKE.test(text)
          ? 'a password-like word'
          : null;
      if (!read) continue;
      out.push({
        code: 'HOLDER_CARRIES_VALUE',
        path: `/holders/${i}/${field}`,
        detail: `holder ${i}'s ${field} carries what reads as a password, key or token (${read}): a holder names who holds it and how to ask them, never the value. Store a value the project may hold as a secret or a testing profile's actor; if it is no value, reword it.`,
      });
      break;
    }
  });
  return out;
}
