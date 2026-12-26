// Lessons owed a step check (REQ-50 BC-6, ISS-2096 E7): an app lesson files nothing; a judge's finding counts toward none.

import {
  type CorrectionSource,
  LESSON_CHECK_AFTER,
  type LessonAbout,
} from '@forge/contracts/lessons';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { corrections, lessons } from '../db/schema-lessons.js';

export const FINDING_SOURCES: ReadonlySet<CorrectionSource> = new Set([
  'verdict_failed',
  'feedback_triaged',
]);

export interface OwedCheck {
  id: string;
  number: number;
  sentence: string;
  reasons: string[];
  repeats: number;
  about: LessonAbout | null;
  output: string | null;
}

export interface OwedRow {
  id: string;
  number: number;
  sentence: string;
  approvedAt: Date | null;
  about: LessonAbout | null;
  scopeItemKind: string | null;
  source: CorrectionSource;
  reason: string;
  saidAt: Date;
}

const sameWords = (reason: string) => reason.trim().replace(/\s+/g, ' ').toLowerCase();

export function owedOf(rows: readonly OwedRow[]): { owed: OwedCheck[]; findings: number } {
  const byLesson = new Map<string, OwedCheck & { said: Set<string> }>();
  let findings = 0;
  for (const r of rows) {
    if (FINDING_SOURCES.has(r.source)) {
      findings += 1;
      continue;
    }
    const owed = byLesson.get(r.id) ?? {
      id: r.id,
      number: r.number,
      sentence: r.sentence,
      reasons: [],
      repeats: 0,
      about: r.about,
      output: r.scopeItemKind,
      said: new Set<string>(),
    };
    byLesson.set(r.id, owed);
    const words = sameWords(r.reason);
    if (owed.said.has(words)) continue;
    owed.said.add(words);
    owed.reasons.push(r.reason);
    if (r.approvedAt && r.saidAt > r.approvedAt) owed.repeats += 1;
  }
  const owed = [...byLesson.values()]
    .filter((o) => o.repeats > 0 || o.reasons.length >= LESSON_CHECK_AFTER)
    .map(({ said: _said, ...o }) => o);
  return { owed, findings };
}

export async function checksOwed(
  projectId: string,
): Promise<{ owed: OwedCheck[]; findings: number }> {
  const rows = await db
    .select({
      id: lessons.id,
      number: lessons.number,
      sentence: lessons.sentence,
      approvedAt: lessons.approvedAt,
      about: lessons.about,
      scopeItemKind: lessons.scopeItemKind,
      source: corrections.source,
      reason: corrections.reason,
      saidAt: corrections.saidAt,
    })
    .from(lessons)
    .innerJoin(
      corrections,
      and(eq(corrections.lessonId, lessons.id), isNull(corrections.rejectedAt)),
    )
    .where(
      and(
        eq(lessons.projectId, projectId),
        eq(lessons.status, 'approved'),
        isNull(lessons.checkIssueId),
        isNull(lessons.routedFeedbackId),
        sql`${lessons.about} IS DISTINCT FROM 'app'`,
      ),
    )
    .orderBy(corrections.saidAt);
  return owedOf(rows);
}

export async function recordRoutedFeedback(lessonId: string, feedbackId: string): Promise<void> {
  await db
    .update(lessons)
    .set({ routedFeedbackId: feedbackId, updatedAt: new Date() })
    .where(and(eq(lessons.id, lessonId), isNull(lessons.routedFeedbackId)));
}
