// Finds what a person already decided in a room by SUBJECT across the whole project, not only on the item a
// question came from (ISS-2129 criterion 5): the owner ruled on ISS-237 (a reason is required when adding a
// customer to a held number) and a master later asked the same thing from a sibling issue, because the only
// read was per item. Core records and reads; it judges nothing: the master reads the match and cites its item.

import { and, desc, eq, inArray } from 'drizzle-orm';
import { db } from '../db/client.js';
import { feedback } from '../db/schema-feedback.js';
import { issues } from '../db/schema-issues.js';
import { requirements } from '../db/schema-requirements.js';
import { supportRoomDecisions } from '../db/schema-support-decisions.js';
import { actorFor, projectResource, requireCan } from '../permissions/index.js';
import type { Outcome } from './outcome.js';

/** The newest decisions of a project read for a subject; older ones are read per item. */
const READ_MAX = 500;
const MATCHES_MAX = 8;

export interface FoundDecision {
  /** The item the decision stands on, as a person names it: ISS-n, FB-n, REQ-n, or null for a question alone. */
  item: string | null;
  key: string;
  value: string;
  by: string;
  message: string | null;
  at: string;
  /** How many of the asked words the decision's key and value hold. */
  matched: number;
}

const WORD = /[\p{L}\p{N}]{3,}/gu;

/** The distinct words of a text, lower case: the subject a decision is searched by. */
export const subjectWords = (text: string): string[] => [
  ...new Set((text.toLowerCase().match(WORD) ?? []).map((w) => w.normalize('NFC'))),
];

/** The current decisions of the project whose key or value share the subject's words, best match first. */
export async function findRoomDecisions(
  actor: { userId: string; projectId: string },
  about: string,
): Promise<Outcome<{ about: string; decisions: FoundDecision[] }>> {
  await requireCan(actorFor(actor.userId), 'project.read', projectResource(actor.projectId));
  const words = subjectWords(about);
  if (words.length === 0) return { ok: true, value: { about, decisions: [] } };
  const rows = await db
    .select()
    .from(supportRoomDecisions)
    .where(eq(supportRoomDecisions.projectId, actor.projectId))
    .orderBy(desc(supportRoomDecisions.createdAt))
    .limit(READ_MAX);
  const replaced = new Set(rows.map((r) => r.supersedesId).filter((x): x is string => !!x));
  const need = Math.min(2, words.length);
  const hits = rows
    .filter((r) => !replaced.has(r.id))
    .map((r) => {
      const held = new Set(subjectWords(`${r.key.replace(/[._-]/g, ' ')} ${r.value}`));
      return { r, matched: words.filter((w) => held.has(w)).length };
    })
    .filter((h) => h.matched >= need)
    .sort((a, b) => b.matched - a.matched || b.r.createdAt.getTime() - a.r.createdAt.getTime())
    .slice(0, MATCHES_MAX);
  const issueIds = hits.flatMap((h) => (h.r.issueId ? [h.r.issueId] : []));
  const feedbackIds = hits.flatMap((h) => (h.r.feedbackId ? [h.r.feedbackId] : []));
  const requirementIds = hits.flatMap((h) => (h.r.requirementId ? [h.r.requirementId] : []));
  const [is, fs, rs] = await Promise.all([
    issueIds.length
      ? db
          .select({ id: issues.id, n: issues.issSeq })
          .from(issues)
          .where(and(inArray(issues.id, issueIds)))
      : [],
    feedbackIds.length
      ? db
          .select({ id: feedback.id, n: feedback.fbSeq })
          .from(feedback)
          .where(inArray(feedback.id, feedbackIds))
      : [],
    requirementIds.length
      ? db
          .select({ id: requirements.id, n: requirements.reqSeq })
          .from(requirements)
          .where(inArray(requirements.id, requirementIds))
      : [],
  ]);
  const keyOf = (r: (typeof hits)[number]['r']): string | null => {
    if (r.issueId) return `ISS-${is.find((i) => i.id === r.issueId)?.n}`;
    if (r.feedbackId) return `FB-${fs.find((f) => f.id === r.feedbackId)?.n}`;
    if (r.requirementId) return `REQ-${rs.find((q) => q.id === r.requirementId)?.n}`;
    return null;
  };
  return {
    ok: true,
    value: {
      about,
      decisions: hits.map(({ r, matched }) => ({
        item: keyOf(r),
        key: r.key,
        value: r.value,
        by: r.decidedBy,
        message: r.messageRef,
        at: r.createdAt.toISOString(),
        matched,
      })),
    },
  };
}
