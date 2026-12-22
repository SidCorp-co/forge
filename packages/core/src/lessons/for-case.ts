import type { CaseLessons } from '@forge/contracts/lessons';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { db } from '../db/client.js';
import { lessonApplications, lessons } from '../db/schema-lessons.js';
import { type LessonEntry, selectLessonEntries } from '../knowledge/index.js';

export const HANDED_LESSONS = 3;
const MIN_SHARED = 2;
const WHY_TERMS = 4;
const TOPIC_TERMS = 30;
const COMMON_SHARE = 0.2;
const MIN_CORPUS = 20;

const FUNCTION_WORDS = new Set(
  'me my we our you your he him his she her it its they them their what which who whom this that these those am is are was were be been being have has had having do does did doing would should could can will may might must shall ought an the and but if or because as until while of at by for with about against between into through during before after above below to from up down in out on off over under again further then once here there when where why how all any both each few more most other some such nor not only own same so than too very just also still never ever always often even yet every per via onto whether either neither one two'.split(
    ' ',
  ),
);

const stem = (w: string) =>
  w.replace(/(ing|ed|es|s)$/, (m, _s, offset: number) => (offset >= 4 ? '' : m));

function termCounts(text: string): Map<string, { word: string; n: number }> {
  const terms = new Map<string, { word: string; n: number }>();
  for (const w of text.toLowerCase().match(/[a-z][a-z0-9]{2,}/g) ?? []) {
    if (FUNCTION_WORDS.has(w)) continue;
    const key = stem(w);
    terms.set(key, { word: w, n: (terms.get(key)?.n ?? 0) + 1 });
  }
  return terms;
}

// Handed on two shared topic words: over-common words weigh nothing and only the case's heaviest words count.
export function rankLessons(
  entries: readonly LessonEntry[],
  caseText: string,
  top = HANDED_LESSONS,
): CaseLessons['handed'] {
  const held = entries.map((e) => ({ e, terms: termCounts(e.sentence) }));
  const df = new Map<string, number>();
  for (const { terms } of held) for (const t of terms.keys()) df.set(t, (df.get(t) ?? 0) + 1);
  const weight = (t: string) => Math.log(1 + held.length / (df.get(t) ?? 1));
  const common = (t: string) =>
    held.length >= MIN_CORPUS && (df.get(t) ?? 0) / held.length > COMMON_SHARE;
  const mine = termCounts(caseText);
  const topic = [...mine]
    .filter(([t]) => df.has(t) && !common(t))
    .sort(([a, x], [b, y]) => weight(b) * (1 + Math.log(y.n)) - weight(a) * (1 + Math.log(x.n)))
    .slice(0, TOPIC_TERMS);
  const wanted = new Map(topic.map(([t, v]) => [t, v.word]));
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
