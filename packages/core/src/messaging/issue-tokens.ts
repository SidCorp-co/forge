/** Recognising an issue reference in prose, and what it resolves to. */

import { LEGACY_ISSUE_PREFIX } from '../lib/issue-ref.js';

/** The reference tokens this project answers to, as a regex. */
export function issueTokenRe(prefixes: readonly string[]): RegExp {
  const alts = [LEGACY_ISSUE_PREFIX, ...prefixes]
    .map((p) => p.toUpperCase().replace(/[^A-Z0-9]/g, ''))
    .filter((p) => p.length > 0);
  return new RegExp(`\\b(${[...new Set(alts)].join('|')})-(\\d{1,6})\\b`, 'gi');
}

/** An issue's display key as a link path holds it (`ISS-1561`): the web opens an issue by it too (ISS-1160). */
export const ISSUE_KEY_SEGMENT_RE = /^[A-Za-z][A-Za-z0-9]{0,9}-\d{1,6}$/;

/** An issue's documentId: any uuid, as the column holds it. */
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface IssueClaims {
  urlIds: string[];
  malformedUrlIds: string[];
  issSeqs: number[];
}

export function extractIssueClaims(reply: string, prefixes: readonly string[] = []): IssueClaims {
  const urlIds: string[] = [];
  const malformedUrlIds: string[] = [];
  for (const m of reply.matchAll(/\/projects\/[^\s/]+\/issues\/([A-Za-z0-9-]+)/g)) {
    const id = m[1] as string;
    if (UUID_RE.test(id)) {
      if (!urlIds.includes(id)) urlIds.push(id);
    } else if (!ISSUE_KEY_SEGMENT_RE.test(id) && !malformedUrlIds.includes(id)) {
      malformedUrlIds.push(id);
    }
  }
  const issSeqs: number[] = [];
  for (const m of reply.matchAll(issueTokenRe(prefixes))) {
    const seq = Number(m[2]);
    if (!issSeqs.includes(seq)) issSeqs.push(seq);
  }
  return { urlIds, malformedUrlIds, issSeqs };
}

// A reply saying it made an issue: the noun after the verb, or an issue key right after it.
// i18n-allow: the regex literals carry the Vietnamese phrasing of the creation claim they police
const ISSUE_NOUN_CLAIM_RE =
  /(?:(?:đã|vừa)\s+tạo\s+(?:một\s+)?(?:issue|task)|\b(?:created|opened|raised|filed)\s+(?:(?:a|an|the|new)\s+)*(?:issue|task|ticket)\b)/iu; // i18n-allow: matches the Vietnamese phrasing of the claim being policed

/**
 * The words of the reply that claim it created an issue, or null. No chat door can create one: the
 * kernel refuses a chat credential `CHAT_FILES_FEEDBACK_NOT_ISSUES`, so the claim is false whatever
 * the turn did. "Opened" is also what `ui_open` does to the person's page (REQ-41 BC-6), so "opened
 * ISS-493" and "opened the issue" are no creation claim where this turn's own `ui_open` opened an
 * issue (`openedKeys`, upper case, the keys it named); "opened a new issue" always is. The words are
 * returned, never a bare yes, so the clause holding them can be cut and the rest of the reply still
 * shown (REQ-41 BC-3).
 */
export function issueCreatedClaim(
  reply: string,
  prefixes: readonly string[] = [],
  openedKeys: ReadonlySet<string> = new Set(),
): string | null {
  const tokens = issueTokenRe(prefixes);
  for (const m of reply.matchAll(new RegExp(ISSUE_NOUN_CLAIM_RE.source, 'giu'))) {
    const theOpened = /^opened\s+the\b/i.test(m[0]);
    if (theOpened && openedKeys.size > 0) continue;
    return m[0];
  }
  const verbs = '(?:\\bcreated|\\bopened|\\braised|(?:đã|vừa)\\s+tạo)'; // i18n-allow: the Vietnamese creation verb
  for (const m of reply.matchAll(new RegExp(`${verbs}\\s+(?:\\*\\*)?${tokens.source}`, 'giu'))) {
    const key = m[0].match(issueTokenRe(prefixes))?.[0]?.toUpperCase();
    if (/^opened\b/i.test(m[0]) && key !== undefined && openedKeys.has(key)) continue;
    return m[0];
  }
  return null;
}
