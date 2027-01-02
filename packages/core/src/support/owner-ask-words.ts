// An owner ask leads with what the record now says of each item it names that is verified, shipped or closed (ISS-2433).

import { type FeedbackPhase, feedbackKey } from '@forge/contracts/feedback';
import { db } from '../db/client.js';
import { feedbackPhasesBySeq } from '../feedback/index.js';
import { activeIssuePrefix, citedIssues } from '../issues/index.js';
import { formatIssueRef, LEGACY_ISSUE_PREFIX } from '../lib/issue-ref.js';
import type { OwnerAskRow } from './owner-ask-store.js';

const FEEDBACK_SAID: Partial<Record<FeedbackPhase, string>> = {
  verified: 'verified',
  resolved: 'shipped',
  declined: 'declined',
};

const ISSUE_SAID: Record<string, string> = {
  awaiting_release: 'landed, awaiting its release',
  closed: 'closed',
  dropped: 'dropped',
};

const FEEDBACK_KEY = /(?<![\p{L}\p{N}_-])FB-(\d+)(?![\p{N}])/gu;

const seqsIn = (text: string, key: RegExp): number[] =>
  [...text.matchAll(key)].map((m) => Number(m[1]));

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export async function recordWordsOf(
  projectId: string,
  asks: readonly Pick<OwnerAskRow, 'id' | 'what' | 'issueId'>[],
): Promise<Map<string, string[]>> {
  const prefix = (await activeIssuePrefix(projectId)) ?? LEGACY_ISSUE_PREFIX;
  const issueKey = new RegExp(`(?<![\\p{L}\\p{N}_-])${escaped(prefix)}-(\\d+)(?![\\p{N}])`, 'gu');
  const named = asks.map((a) => ({
    a,
    fb: seqsIn(a.what, FEEDBACK_KEY),
    iss: seqsIn(a.what, issueKey),
  }));
  const [phases, issues] = await Promise.all([
    feedbackPhasesBySeq(
      projectId,
      named.flatMap((n) => n.fb),
    ),
    citedIssues(
      projectId,
      {
        ids: named.flatMap((n) => (n.a.issueId ? [n.a.issueId] : [])),
        seqs: named.flatMap((n) => n.iss),
      },
      db,
    ),
  ]);
  const issueSaid = (i: { issSeq: number; status: string }) => {
    const said = ISSUE_SAID[i.status];
    return said ? `${formatIssueRef(prefix, i.issSeq)} ${said}` : null;
  };
  const words = new Map<string, string[]>();
  for (const { a, fb, iss } of named) {
    const own = issues.filter((i) => i.id === a.issueId || iss.includes(i.issSeq));
    const said = [
      ...[...new Set(fb)].map((seq) => {
        const phase = phases.get(seq);
        const word = phase ? FEEDBACK_SAID[phase] : undefined;
        return word ? `${feedbackKey(seq)} ${word}` : null;
      }),
      ...own.map(issueSaid),
    ].filter((w): w is string => w !== null);
    if (said.length > 0) words.set(a.id, [...new Set(said)]);
  }
  return words;
}
