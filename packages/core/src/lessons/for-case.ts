import type { CaseLessons } from '@forge/contracts/lessons';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { lessonApplications, lessons } from '../db/schema-lessons.js';
import { type LessonEntry, selectLessonEntries } from '../knowledge/index.js';

export const HANDED_LESSONS = 3;
const MIN_SHARED = 2;
const WHY_TERMS = 4;

const STOP = new Set(
  'the and for with that this from when then than have has had are was were will would can not but its into onto your you their them they each every any all one two per via out off use used using also only more most such both once same other made make makes get gets set sets new old'.split(
    ' ',
  ),
);

const stem = (w: string) =>
  w.replace(/(ing|ed|es|s)$/, (m, _s, offset: number) => (offset >= 4 ? '' : m));

function termsOf(text: string): Map<string, string> {
  const terms = new Map<string, string>();
  for (const w of text.toLowerCase().match(/[a-z][a-z0-9]{2,}/g) ?? []) {
    if (!STOP.has(w)) terms.set(stem(w), w);
  }
  return terms;
}

/**
 * The lessons that read nearest a case's words, nearest first: each term weighs by how few lessons
 * hold it, so a lesson shares the case's rare words before its common ones, and a lesson sharing
 * fewer than two terms is not handed. `why` is the terms shared.
 */
export function rankLessons(
  entries: readonly LessonEntry[],
  caseText: string,
  top = HANDED_LESSONS,
): CaseLessons['handed'] {
  const wanted = termsOf(caseText);
  const held = entries.map((e) => ({ e, terms: termsOf(e.sentence) }));
  const df = new Map<string, number>();
  for (const { terms } of held) for (const t of terms.keys()) df.set(t, (df.get(t) ?? 0) + 1);
  const weight = (t: string) => Math.log(1 + held.length / (df.get(t) ?? 1));
  return held
    .map(({ e, terms }) => {
      const shared = [...terms.keys()]
        .filter((t) => wanted.has(t))
        .sort((a, b) => weight(b) - weight(a));
      return { e, shared, score: shared.reduce((n, t) => n + weight(t), 0) };
    })
    .filter((x) => x.shared.length >= MIN_SHARED)
    .sort((a, b) => b.score - a.score || b.e.meta.number - a.e.meta.number)
    .slice(0, top)
    .map(({ e, shared }) => ({
      key: `L-${e.meta.number}`,
      slug: e.slug,
      sentence: e.sentence,
      why: shared.slice(0, WHY_TERMS).map((t) => wanted.get(t) ?? t),
    }));
}

const SAY =
  'Handed because their words match this case. Open the ones that fit by slug; end the comment that reports what you did with `Lessons applied: L-n` for each that changed it, which counts one reuse hit on this case.';

/** What the read of one case hands its agent, and the reuse hits already counted on it. */
export async function lessonsForCase(input: {
  projectId: string;
  key: string;
  text: string;
}): Promise<CaseLessons> {
  const entries = await selectLessonEntries(input.projectId);
  const handed = rankLessons(entries, input.text);
  if (handed.length === 0) return { handed, reuseHits: 0, applied: [], say: SAY };
  const rows = await db
    .select({ number: lessons.number })
    .from(lessonApplications)
    .innerJoin(lessons, eq(lessons.id, lessonApplications.lessonId))
    .where(
      and(
        eq(lessonApplications.projectId, input.projectId),
        eq(lessonApplications.outputKind, 'issue'),
        eq(lessonApplications.outputRef, input.key),
        isNull(lessonApplications.wrongAt),
        inArray(
          lessons.number,
          handed.map((h) => Number(h.key.slice(2))),
        ),
      ),
    );
  const applied = rows.map((r) => `L-${r.number}`).sort();
  return { handed, reuseHits: applied.length, applied, say: SAY };
}
