// Lessons owed a step reading (REQ-50 BC-6, ISS-2096 E7, c31): a judge's finding counts toward none.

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

export interface OwedCorrection {
  id: string;
  source: CorrectionSource;
  reason: string;
  repeat: boolean;
}

export interface OwedCheck {
  id: string;
  number: number;
  sentence: string;
  corrections: OwedCorrection[];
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
  stepReadAt: Date | null;
  correctionId: string;
  source: CorrectionSource;
  reason: string;
  saidAt: Date;
}

export const owesReading = (said: readonly OwedCorrection[]): boolean =>
  said.some((c) => c.repeat) || said.length >= LESSON_CHECK_AFTER;

const sameWords = (reason: string) => reason.trim().replace(/\s+/g, ' ').toLowerCase();

export function owedOf(rows: readonly OwedRow[]): { owed: OwedCheck[]; findings: number } {
  const byLesson = new Map<
    string,
    OwedCheck & { said: Set<string>; lastSaid: Date; readAt: Date | null }
  >();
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
      corrections: [],
      reasons: [],
      repeats: 0,
      about: r.about,
      output: r.scopeItemKind,
      said: new Set<string>(),
      lastSaid: r.saidAt,
      readAt: r.stepReadAt,
    };
    byLesson.set(r.id, owed);
    const words = sameWords(r.reason);
    if (owed.said.has(words)) continue;
    owed.said.add(words);
    const repeat = Boolean(r.approvedAt && r.saidAt > r.approvedAt);
    owed.corrections.push({ id: r.correctionId, source: r.source, reason: r.reason, repeat });
    owed.reasons.push(r.reason);
    if (repeat) owed.repeats += 1;
    if (r.saidAt > owed.lastSaid) owed.lastSaid = r.saidAt;
  }
  const owed = [...byLesson.values()]
    .filter((o) => owesReading(o.corrections) && !(o.readAt && o.readAt >= o.lastSaid))
    .map(({ said: _said, lastSaid: _last, readAt: _read, ...o }) => o);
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
      stepReadAt: lessons.stepReadAt,
      correctionId: corrections.id,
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

/** Read and kept as knowledge: the lesson is read again only once a newer correction joins it. */
export async function recordStepRead(lessonId: string, at: Date): Promise<void> {
  await db
    .update(lessons)
    .set({ stepReadAt: at, updatedAt: at })
    .where(and(eq(lessons.id, lessonId), isNull(lessons.routedFeedbackId)));
}
