import { BOX_LOGIN_FIELDS } from '@forge/contracts/project-holders';
import { secretSpans } from '@forge/observability';
import type { ConfigRefusal } from './rules.js';
import type { ProjectDocument } from './schema.js';

const PASSWORD_LIKE = /(?=\S*[a-z])(?=\S*\d)\S*[!#$%^&*+=?~]\S*/iu;

const valueRead = (text: string): string | null => {
  const span = secretSpans(text)[0];
  return span ? `a ${span.shape} value` : PASSWORD_LIKE.test(text) ? 'a password-like word' : null;
};

/** A box login names the file a test login is kept in, never its value (ISS-2284 c94). */
export function checkBoxLogins(doc: Pick<ProjectDocument, 'boxLogins'>): ConfigRefusal[] {
  const out: ConfigRefusal[] = [];
  const known = new Set<string>(BOX_LOGIN_FIELDS);
  (doc.boxLogins ?? []).forEach((l, i) => {
    const extra = Object.keys(l).find((k) => !known.has(k));
    const field = extra ?? BOX_LOGIN_FIELDS.find((f) => valueRead(String(l[f])) !== null);
    if (!field) return;
    out.push({
      code: 'BOX_LOGIN_CARRIES_VALUE',
      path: `/boxLogins/${i}/${field}`,
      detail: extra
        ? `box login ${i} carries \`${extra}\`: a box login says only where the login is kept (${BOX_LOGIN_FIELDS.join(', ')}), never its value; drop that key, and the file on the box keeps the value.`
        : `box login ${i}'s ${field} reads as a value (${valueRead(String(l[field]))}): a box login names the file a login is kept in on the box, never its contents; if it is no value, reword it.`,
    });
  });
  return out;
}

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
