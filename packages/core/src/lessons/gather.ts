/**
 * What the steward's lessons pass reads and writes here (REQ-50 BC-2, BC-5..BC-7): the corrections
 * no lesson holds yet beside the lessons that could hold them, a correction linked to the lesson it
 * repeats, the proposals and open confusions it settles, the retirements now due, and the lessons
 * owed a check. The pass itself, and the model it asks, are the steward's (`steward/lessons-pass.ts`).
 */

import {
  LESSON_UNUSED_DAYS,
  type LessonAbout,
  type LessonConfusionKind,
  type LessonResolution,
  type LessonRetireReason,
  type LessonScope,
  lessonKey,
} from '@forge/contracts/lessons';
import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { db } from '../db/client.js';
import { corrections, lessonConfusions, lessons } from '../db/schema-lessons.js';
import { sqlTimestamp } from '../db/sql-timestamp.js';
import { lessonEntrySlug, markLessonEntryWaiting } from '../knowledge/index.js';
import { lastOpenedOf } from '../run-context/index.js';
import { correctionThread, type ThreadPost } from './correction-thread.js';

const DAY_MS = 86_400_000;
/**
 * The corrections one grouping reads: the newest, so a correction said today always reaches the
 * steward. Read oldest-first, a project with more than this many lone corrections handed the same
 * oldest ones to every pass, and nothing said after them was ever grouped (ISS-867: 193 corrections
 * in October, 0 lessons). A lone correction older than the window waits until a newer one repeats it.
 */
export const GATHER_CORRECTIONS = 60;
/**
 * Proposals, and confusions, the steward settles in one pass; the rest wait for the next. Each read
 * takes the items least recently tried first, and an attempt that settles nothing marks its item
 * tried (`deferLesson` for a proposal, `deferConfusion` for a confusion), so it goes to the back: of W
 * waiting, every one is reached within ⌈W / SETTLE_PER_PASS⌉ passes, however many keep failing and
 * however many of them sit on one lesson.
 */
const SETTLE_PER_PASS = 10;

export interface GatherCorrection {
  id: string;
  source: string;
  itemKind: string;
  itemKey: string;
  areaId: string | null;
  reason: string;
  /** For a correction said in a chat or a room: the reply and the posts it answers, oldest first (ISS-1251). */
  thread?: ThreadPost[];
}

/** The posts a grouping reads around each chat or room correction: fewer than capture reads, over a whole window. */
export const GATHER_THREAD_POSTS = 4;
const THREADED_SOURCES = new Set(['chat', 'room']);

export interface GatherLesson {
  number: number;
  sentence: string;
  status: 'proposed' | 'approved';
  scope: string;
}

/** The newest corrections no lesson holds and the steward has not rejected, shown oldest first, beside the live lessons. */
export async function gatherInput(
  projectId: string,
): Promise<{ corrections: GatherCorrection[]; lessons: GatherLesson[] }> {
  const [open, live] = await Promise.all([
    db
      .select({
        id: corrections.id,
        source: corrections.source,
        itemKind: corrections.itemKind,
        itemKey: corrections.itemKey,
        areaId: corrections.areaId,
        reason: corrections.reason,
        itemId: corrections.itemId,
        sourceRef: corrections.sourceRef,
      })
      .from(corrections)
      .where(
        and(
          eq(corrections.projectId, projectId),
          isNull(corrections.lessonId),
          isNull(corrections.rejectedAt),
        ),
      )
      .orderBy(desc(corrections.saidAt))
      .limit(GATHER_CORRECTIONS),
    db
      .select({
        number: lessons.number,
        sentence: lessons.sentence,
        status: lessons.status,
        scopeKind: lessons.scopeKind,
        scopeAreaId: lessons.scopeAreaId,
        scopeItemKind: lessons.scopeItemKind,
      })
      .from(lessons)
      .where(
        and(eq(lessons.projectId, projectId), inArray(lessons.status, ['proposed', 'approved'])),
      ),
  ]);
  const threaded = await Promise.all(
    open.reverse().map(async ({ itemId, sourceRef, ...c }) => {
      if (!THREADED_SOURCES.has(c.source)) return c;
      const thread = await correctionThread(c.id, itemId, sourceRef, GATHER_THREAD_POSTS);
      return thread.length > 0 ? { ...c, thread } : c;
    }),
  );
  return {
    corrections: threaded,
    lessons: live.map((l) => ({
      number: l.number,
      sentence: l.sentence,
      status: l.status as 'proposed' | 'approved',
      scope:
        l.scopeKind === 'project'
          ? 'project'
          : `${l.scopeKind}:${l.scopeAreaId ?? l.scopeItemKind}`,
    })),
  };
}

/** Link each correction to the live lesson it repeats; one already linked or rejected is left. */
export async function linkRepeats(
  projectId: string,
  links: ReadonlyArray<{ correction: string; lesson: number }>,
): Promise<number> {
  let linked = 0;
  for (const link of links) {
    const [lesson] = await db
      .select({ id: lessons.id })
      .from(lessons)
      .where(
        and(
          eq(lessons.projectId, projectId),
          eq(lessons.number, link.lesson),
          inArray(lessons.status, ['proposed', 'approved']),
        ),
      );
    if (!lesson) continue;
    const moved = await db
      .update(corrections)
      .set({ lessonId: lesson.id, linkedAt: new Date() })
      .where(
        and(
          eq(corrections.projectId, projectId),
          eq(corrections.id, link.correction),
          isNull(corrections.lessonId),
          isNull(corrections.rejectedAt),
        ),
      )
      .returning({ id: corrections.id });
    linked += moved.length;
  }
  return linked;
}

/**
 * The steward's finding that a correction is not one (BC-2): when, by whom and why, each in its own
 * statement; one already linked or rejected is left. A rejected correction is never linked, grouped
 * or counted as a correction again.
 */
export async function rejectCorrections(
  projectId: string,
  stewardId: string,
  rejections: ReadonlyArray<{ correction: string; reason: string }>,
): Promise<string[]> {
  const rejected: string[] = [];
  for (const r of rejections) {
    const moved = await db
      .update(corrections)
      .set({ rejectedAt: new Date(), rejectedBy: stewardId, rejectedReason: r.reason })
      .where(
        and(
          eq(corrections.projectId, projectId),
          eq(corrections.id, r.correction),
          isNull(corrections.lessonId),
          isNull(corrections.rejectedAt),
        ),
      )
      .returning({ id: corrections.id });
    rejected.push(...moved.map((m) => m.id));
  }
  return rejected;
}

export interface RetirementDue {
  number: number;
  reason: LessonRetireReason;
  /** The lesson that replaced it, for a superseded one. */
  supersededBy: number | null;
}

const replacing = alias(lessons, 'replacing');

/**
 * Each approved lesson the steward now retires (BC-7): superseded by another, or neither applied,
 * approved, nor opened by its slug in the last `LESSON_UNUSED_DAYS` days. A held lesson waits for its
 * confusion.
 */
export async function retirementsDue(projectId: string, now: Date): Promise<RetirementDue[]> {
  const cutoff = new Date(now.getTime() - LESSON_UNUSED_DAYS * DAY_MS);
  const lastUse = sql`GREATEST(${lessons.approvedAt}, ${lessons.lastAppliedAt})`;
  const due = await db
    .select({ number: lessons.number, supersededBy: replacing.number })
    .from(lessons)
    .leftJoin(replacing, eq(replacing.id, lessons.supersededById))
    .where(
      and(
        eq(lessons.projectId, projectId),
        eq(lessons.status, 'approved'),
        or(isNotNull(lessons.supersededById), sql`${lastUse} < ${sqlTimestamp(cutoff)}`),
      ),
    )
    .orderBy(asc(lessons.number));
  // use renews (ISS-1251 §5): a lesson an agent opened by its slug inside the window is in use, though
  // no `Lessons applied:` line named it; only one neither applied nor opened is retired as unused
  const unused = due.filter((d) => !d.supersededBy).map((d) => lessonEntrySlug(d.number));
  const opened = await lastOpenedOf(projectId, unused, cutoff);
  return due
    .filter((d) => d.supersededBy || !opened.has(lessonEntrySlug(d.number)))
    .map((d) => ({
      number: d.number,
      reason: d.supersededBy ? 'superseded' : 'unused',
      supersededBy: d.supersededBy,
    }));
}

const scopeOf = (
  row: Pick<typeof lessons.$inferSelect, 'scopeKind' | 'scopeAreaId' | 'scopeItemKind'>,
): LessonScope =>
  row.scopeKind === 'area' && row.scopeAreaId
    ? { kind: 'area', areaId: row.scopeAreaId }
    : row.scopeKind === 'item_kind' && row.scopeItemKind
      ? { kind: 'item_kind', itemKind: row.scopeItemKind }
      : { kind: 'project' };

export interface ProposedLesson {
  number: number;
  sentence: string;
  scope: LessonScope;
  about: LessonAbout | null;
  supersedes: number | null;
  /** Each correction it was grouped from: the item it corrected and the reason as said. */
  corrections: { itemKey: string; reason: string }[];
}

/** The proposals waiting for the steward to settle, least recently tried first, with their corrections. */
export async function proposedLessons(projectId: string): Promise<ProposedLesson[]> {
  const superseded = alias(lessons, 'superseded');
  const rows = await db
    .select({
      id: lessons.id,
      number: lessons.number,
      sentence: lessons.sentence,
      scopeKind: lessons.scopeKind,
      scopeAreaId: lessons.scopeAreaId,
      scopeItemKind: lessons.scopeItemKind,
      about: lessons.about,
      supersedes: superseded.number,
    })
    .from(lessons)
    .leftJoin(superseded, eq(superseded.id, lessons.supersedesId))
    .where(and(eq(lessons.projectId, projectId), eq(lessons.status, 'proposed')))
    .orderBy(asc(lessons.updatedAt), asc(lessons.number))
    .limit(SETTLE_PER_PASS);
  const said = rows.length
    ? await db
        .select({
          lessonId: corrections.lessonId,
          itemKey: corrections.itemKey,
          reason: corrections.reason,
        })
        .from(corrections)
        .where(
          and(
            inArray(
              corrections.lessonId,
              rows.map((r) => r.id),
            ),
            isNull(corrections.rejectedAt),
          ),
        )
        .orderBy(asc(corrections.saidAt))
    : [];
  return rows.map((r) => ({
    number: r.number,
    sentence: r.sentence,
    scope: scopeOf(r),
    about: r.about,
    supersedes: r.supersedes,
    corrections: said
      .filter((c) => c.lessonId === r.id)
      .map((c) => ({ itemKey: c.itemKey, reason: c.reason })),
  }));
}

export interface OpenConfusion {
  id: string;
  kind: LessonConfusionKind;
  lesson: { number: number; sentence: string; scope: LessonScope; anchor: string | null };
  /** What it is held against: another lesson (its key and sentence), or a requirement, design or output ref. */
  other: { lesson: string | null; sentence: string | null; ref: string | null };
  sides: { lesson: string; other: string };
  recommended: { resolution: LessonResolution; sentence: string | null };
}

/**
 * The confusions open on held lessons, least recently tried first (`tried_at`, else when it was
 * raised): one that failed goes behind the rest, on its own lesson as across lessons.
 */
export async function openConfusions(projectId: string): Promise<OpenConfusion[]> {
  const against = alias(lessons, 'against');
  const rows = await db
    .select({
      id: lessonConfusions.id,
      kind: lessonConfusions.kind,
      number: lessons.number,
      sentence: lessons.sentence,
      anchor: lessons.anchor,
      scopeKind: lessons.scopeKind,
      scopeAreaId: lessons.scopeAreaId,
      scopeItemKind: lessons.scopeItemKind,
      againstNumber: against.number,
      againstSentence: against.sentence,
      otherRef: lessonConfusions.otherRef,
      sideLesson: lessonConfusions.sideLesson,
      sideOther: lessonConfusions.sideOther,
      recommended: lessonConfusions.recommended,
      recommendedSentence: lessonConfusions.recommendedSentence,
    })
    .from(lessonConfusions)
    .innerJoin(lessons, eq(lessons.id, lessonConfusions.lessonId))
    .leftJoin(against, eq(against.id, lessonConfusions.otherLessonId))
    .where(and(eq(lessonConfusions.projectId, projectId), isNull(lessonConfusions.decidedAt)))
    .orderBy(
      asc(sql`COALESCE(${lessonConfusions.triedAt}, ${lessonConfusions.raisedAt})`),
      asc(lessonConfusions.raisedAt),
    )
    .limit(SETTLE_PER_PASS);
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    lesson: { number: r.number, sentence: r.sentence, scope: scopeOf(r), anchor: r.anchor },
    other: {
      lesson: r.againstNumber ? lessonKey(r.againstNumber) : null,
      sentence: r.againstSentence,
      ref: r.otherRef,
    },
    sides: { lesson: r.sideLesson, other: r.sideOther },
    recommended: {
      resolution: r.recommended as LessonResolution,
      sentence: r.recommendedSentence,
    },
  }));
}

/**
 * An attempt to settle a proposal left it waiting: its `updated_at` moves to now, so the next pass
 * reaches the proposals behind it first. Its status and text are untouched.
 */
export async function deferLesson(projectId: string, number: number): Promise<void> {
  await db
    .update(lessons)
    .set({ updatedAt: new Date() })
    .where(and(eq(lessons.projectId, projectId), eq(lessons.number, number)));
}

/**
 * An attempt to settle a confusion left it open: its `tried_at` moves to now, so the next pass reaches
 * the confusions behind it first, and the held lesson's entry says what it waits on (`waitsOn`).
 */
export async function deferConfusion(
  projectId: string,
  id: string,
  waitsOn: string,
): Promise<void> {
  const [held] = await db
    .update(lessonConfusions)
    .set({ triedAt: new Date() })
    .from(lessons)
    .where(
      and(
        eq(lessonConfusions.projectId, projectId),
        eq(lessonConfusions.id, id),
        isNull(lessonConfusions.decidedAt),
        eq(lessons.id, lessonConfusions.lessonId),
      ),
    )
    .returning({ number: lessons.number });
  if (held) await markLessonEntryWaiting(db, projectId, held.number, waitsOn);
}

/**
 * The projects a lessons pass has work in: an unheld correction not rejected, a proposal to settle, a held lesson
 * whose confusion waits, an approved lesson to age, or a figure in this month or the last to record
 * (BC-8): a correction said, a lesson approved or a confusion raised or settled since the last began.
 */
export async function projectsWithLessonWork(now: Date): Promise<string[]> {
  const since = sqlTimestamp(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)));
  const rows = await db.execute<{ project_id: string }>(sql`
    SELECT DISTINCT project_id FROM corrections WHERE (lesson_id IS NULL AND rejected_at IS NULL) OR said_at >= ${since}
    UNION
    SELECT DISTINCT project_id FROM lessons
     WHERE status IN ('proposed', 'approved', 'held') OR approved_at >= ${since}
    UNION
    SELECT DISTINCT project_id FROM lesson_confusions
     WHERE raised_at >= ${since} OR decided_at >= ${since}`);
  return [...rows].map((r) => r.project_id);
}
