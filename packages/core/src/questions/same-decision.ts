import type { QuestionStep } from '../db/schema-questions.js';

export const foldedWords = (step: Pick<QuestionStep, 'prompt' | 'plain'> | undefined): string =>
  (step?.plain?.trim() || step?.prompt || '').toLowerCase().replace(/\s+/g, ' ').trim();

interface Candidate {
  id: string;
  createdAt: Date;
  words: string;
  issueKey?: string | null;
}

const ISSUE_KEY = /\b[a-z][a-z0-9]{0,9}-\d+\b/g;
const SHORT_ID = /\b[0-9a-f]{8}\b/g;

// A repeat has the same words or names an earlier question's id, or, standing on no issue of its own, an earlier
// question's sole issue key; a shared thread is no link, nor another issue named in passing (ISS-2432 c2).
export function duplicatesOf(candidates: readonly Candidate[]): Map<string, string> {
  const ordered = [...candidates].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id),
  );
  const dup = new Map<string, string>();
  const rootOf = (id: string) => dup.get(id) ?? id;
  const byWords = new Map<string, string>();
  const onIssue = new Map<string, Candidate[]>();
  for (const c of candidates) {
    const key = c.issueKey?.toLowerCase();
    if (key) onIssue.set(key, [...(onIssue.get(key) ?? []), c]);
  }
  const seen: Candidate[] = [];
  const cited = (c: Candidate): string | undefined => {
    for (const short of c.words.match(SHORT_ID) ?? []) {
      const hit = seen.find((e) => e.id.startsWith(short));
      if (hit) return rootOf(hit.id);
    }
    if (c.issueKey) return undefined;
    for (const key of c.words.match(ISSUE_KEY) ?? []) {
      const roots = new Set(
        (onIssue.get(key) ?? []).filter((e) => e !== c).map((e) => rootOf(e.id)),
      );
      const [only] = roots;
      if (roots.size === 1 && only && seen.some((e) => e.id === only)) return only;
    }
    return undefined;
  };
  for (const c of ordered) {
    const first = (c.words ? byWords.get(c.words) : undefined) ?? cited(c);
    if (first) dup.set(c.id, first);
    if (c.words && !byWords.has(c.words)) byWords.set(c.words, rootOf(c.id));
    seen.push(c);
  }
  return dup;
}
