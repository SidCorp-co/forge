// Core's storage for the replay of the room agent's replies (ISS-1528): the redacted fixtures the
// export step keeps and the conclusion kept on each release run. Written by the export step and the
// release check alone, read by the release check alone, inside core's process: no route, tool or
// door reads a row out, so the access grant over them is core's own.

import type {
  ReleaseReplayPictures,
  ReleaseReplayShape,
  ReleaseReplayView,
} from '@forge/contracts/release-page';
import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { pipelineRuns } from '../db/schema.js';
import { knowledgeEntries } from '../db/schema-knowledge.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import { supportReplayChecks, supportReplayFixtures } from '../db/schema-support-replay.js';
import type { ReleaseReplayReport } from './reply-release-check.js';
import type { RoomRow } from './store.js';
import type { ThreadFixture } from './thread-fixture.js';

/** What the export and the check need from storage; a test hands its own where no database is wanted. */
export interface ReplayStore {
  /** The rooms that hold `thread`: one where it is found, none where it never was. */
  roomsOfThread(thread: string): Promise<RoomRow[]>;
  /** The project's own terms: its glossary entries' titles and aliases. */
  termsOf(projectId: string): Promise<string[]>;
  saveFixture(input: {
    projectId: string;
    roomId: string;
    name: string;
    fixture: ThreadFixture;
  }): Promise<void>;
  /** Every stored fixture, by configured name. */
  fixtures(): Promise<{ name: string; fixture: ThreadFixture }[]>;
  /** Whether a conclusion is already kept on the release run (an outbox redelivery finds it and runs nothing); an `error` row is no conclusion, so a retry runs again. */
  checkedRun(runId: string): Promise<boolean>;
  /** The versions of releases shipped since `since` that have no row at all: the handler never saw them. */
  unreplayed(since: Date): Promise<string[]>;
  /** When the build the release run names was deployed (its ship stamp), or null where the run holds none. */
  shippedAt(runId: string): Promise<Date | null>;
  /** When the next release of the same project shipped after this run's, or null where none has: the upper bound of this build's own replies. */
  nextShippedAfter(runId: string): Promise<Date | null>;
  /**
   * The replay that came just before this run's in the same project and ran (pass, fail or not_run), as it was
   * kept, or null where there is none: what a repeat is read against (ISS-1534).
   */
  previousReplay(projectId: string, runId: string): Promise<PreviousReplay | null>;
  saveCheck(input: {
    projectId: string;
    runId: string;
    version: string;
    report: ReleaseReplayReport;
    reopened: string[];
    /** The reply-rule breaches this replay counted; unset where it counted none. */
    barBreaches?: RecordedBreach[];
  }): Promise<void>;
}

/** A reply-rule breach as a replay row keeps it: the room and the rule, the two a repeat is matched on. */
export interface RecordedBreach {
  room: string;
  rule: string;
}

export interface PreviousReplay {
  version: string;
  /** The `thread` and `rule` of each finding the previous replay drew. */
  findings: { thread: string; rule: string }[];
  /** Null where the previous replay counted no reply rules. */
  barBreaches: RecordedBreach[] | null;
}

export const dbReplayStore: ReplayStore = {
  async roomsOfThread(thread) {
    const ids = await db
      .selectDistinct({ roomId: supportActions.roomId })
      .from(supportActions)
      .where(eq(supportActions.thread, thread))
      .limit(3);
    if (ids.length === 0) return [];
    return db
      .select()
      .from(supportRooms)
      .where(
        inArray(
          supportRooms.id,
          ids.map((i) => i.roomId),
        ),
      );
  },

  async termsOf(projectId) {
    const rows = await db
      .select({ title: knowledgeEntries.title, term: knowledgeEntries.term })
      .from(knowledgeEntries)
      .where(and(eq(knowledgeEntries.projectId, projectId), eq(knowledgeEntries.kind, 'glossary')));
    return rows.flatMap((r) => {
      const aliases = (r.term as { aliases?: Record<string, unknown> } | null)?.aliases ?? {};
      const listed = Object.values(aliases).flatMap((v) =>
        Array.isArray(v) ? v.filter((a): a is string => typeof a === 'string') : [],
      );
      return [r.title, ...listed];
    });
  },

  async saveFixture(input) {
    await db
      .insert(supportReplayFixtures)
      .values({ ...input, exportedAt: new Date() })
      .onConflictDoUpdate({
        target: supportReplayFixtures.name,
        set: {
          projectId: input.projectId,
          roomId: input.roomId,
          fixture: input.fixture,
          exportedAt: sql`now()`,
        },
      });
  },

  async fixtures() {
    const rows = await db
      .select({ name: supportReplayFixtures.name, fixture: supportReplayFixtures.fixture })
      .from(supportReplayFixtures)
      .orderBy(supportReplayFixtures.name);
    return rows.map((r) => ({ name: r.name, fixture: r.fixture as ThreadFixture }));
  },

  async checkedRun(runId) {
    const row = await replayCheckOfRun(runId);
    return row !== null && row.verdict !== 'error';
  },

  async unreplayed(since) {
    const rows = await db
      .select({ version: pipelineRuns.releaseVersion })
      .from(pipelineRuns)
      .leftJoin(supportReplayChecks, eq(supportReplayChecks.runId, pipelineRuns.id))
      .where(
        and(
          isNotNull(pipelineRuns.releaseVersion),
          gt(pipelineRuns.releaseReleasedAt, since),
          isNull(supportReplayChecks.id),
        ),
      )
      .orderBy(desc(pipelineRuns.releaseReleasedAt))
      .limit(10);
    return rows.flatMap((r) => (r.version ? [r.version] : []));
  },

  async shippedAt(runId) {
    const [row] = await db
      .select({ at: pipelineRuns.releaseReleasedAt })
      .from(pipelineRuns)
      .where(eq(pipelineRuns.id, runId))
      .limit(1);
    return row?.at ?? null;
  },

  async nextShippedAfter(runId) {
    const [run] = await db
      .select({ at: pipelineRuns.releaseReleasedAt, projectId: pipelineRuns.projectId })
      .from(pipelineRuns)
      .where(eq(pipelineRuns.id, runId))
      .limit(1);
    if (!run?.at) return null;
    const [next] = await db
      .select({ at: pipelineRuns.releaseReleasedAt })
      .from(pipelineRuns)
      .where(
        and(
          eq(pipelineRuns.projectId, run.projectId),
          isNotNull(pipelineRuns.releaseVersion),
          ne(pipelineRuns.id, runId),
          sql`${pipelineRuns.releaseReleasedAt} > (SELECT r.release_released_at FROM pipeline_runs r WHERE r.id = ${runId}::uuid)`,
        ),
      )
      .orderBy(asc(pipelineRuns.releaseReleasedAt))
      .limit(1);
    return next?.at ?? null;
  },

  async previousReplay(projectId, runId) {
    const [row] = await db
      .select()
      .from(supportReplayChecks)
      .where(
        and(
          eq(supportReplayChecks.projectId, projectId),
          ne(supportReplayChecks.runId, runId),
          inArray(supportReplayChecks.verdict, ['pass', 'fail', 'not_run']),
        ),
      )
      .orderBy(desc(supportReplayChecks.checkedAt))
      .limit(1);
    if (!row) return null;
    return {
      version: row.version,
      findings: (row.findings as { thread: string; rule: string }[]) ?? [],
      barBreaches: (row.barBreaches as RecordedBreach[] | null) ?? null,
    };
  },

  async saveCheck({ projectId, runId, version, report, reopened, barBreaches }) {
    await db
      .insert(supportReplayChecks)
      .values({
        projectId,
        runId,
        version,
        verdict: report.verdict,
        reason: report.reason,
        touched: report.touched,
        threads: report.threads,
        replies: report.replies,
        findings: report.findings,
        reopened,
        barBreaches: barBreaches ?? null,
        shape: report.shape ?? null,
      })
      .onConflictDoUpdate({
        target: supportReplayChecks.runId,
        set: {
          verdict: report.verdict,
          reason: report.reason,
          touched: report.touched,
          threads: report.threads,
          replies: report.replies,
          findings: report.findings,
          reopened,
          barBreaches: barBreaches ?? null,
          shape: report.shape ?? null,
          checkedAt: sql`now()`,
        },
      });
  },
};

/** The conclusion last kept on a release run, or null where none was. Read by core's own tests and checks. */
export async function replayCheckOfRun(runId: string) {
  const [row] = await db
    .select()
    .from(supportReplayChecks)
    .where(eq(supportReplayChecks.runId, runId))
    .orderBy(desc(supportReplayChecks.checkedAt))
    .limit(1);
  return row ?? null;
}

/** The conclusion kept on a release run as a release page reads it: the verdict, why, and the thread and rule of each finding. Null where none was kept. */
export async function replayViewOfRun(runId: string): Promise<ReleaseReplayView | null> {
  const row = await replayCheckOfRun(runId);
  if (!row) return null;
  const findings = Array.isArray(row.findings)
    ? (row.findings as { thread: string; rule: string }[])
    : [];
  return {
    verdict: row.verdict,
    reason: row.reason,
    checkedAt: row.checkedAt.toISOString(),
    threads: row.threads,
    replies: row.replies,
    findings: findings.map((f) => ({ thread: f.thread, rule: f.rule })),
    reopened: row.reopened.length,
    shape: shapeOf(row.shape),
  };
}

const SHAPE_FIGURES = [
  'replies',
  'questions',
  'questionsInShape',
  'medianLines',
  'longestLines',
] as const;

const PICTURE_FIGURES = [
  'screens',
  'screensPictured',
  'flowsAndChoices',
  'flowsAndChoicesPictured',
  'unrecorded',
] as const;

const picturesOf = (v: unknown): ReleaseReplayPictures | null => {
  if (typeof v !== 'object' || v === null) return null;
  const kept = v as Record<string, unknown>;
  if (!PICTURE_FIGURES.every((k) => typeof kept[k] === 'number')) return null;
  return Object.fromEntries(
    PICTURE_FIGURES.map((k) => [k, kept[k]]),
  ) as unknown as ReleaseReplayPictures;
};

const sideOf = (v: unknown): ReleaseReplayShape | null => {
  if (typeof v !== 'object' || v === null) return null;
  const side = v as Record<string, unknown>;
  const n = (k: (typeof SHAPE_FIGURES)[number]) => side[k] as number;
  if (!SHAPE_FIGURES.every((k) => typeof side[k] === 'number')) return null;
  const pictures = picturesOf(side.pictures);
  return {
    replies: n('replies'),
    questions: n('questions'),
    questionsInShape: n('questionsInShape'),
    medianLines: n('medianLines'),
    longestLines: n('longestLines'),
    ...(pictures ? { pictures } : {}),
  };
};

function shapeOf(v: unknown): NonNullable<ReleaseReplayView['shape']> | null {
  const kept = (v ?? {}) as { before?: unknown; after?: unknown; threads?: unknown };
  const before = sideOf(kept.before);
  const after = sideOf(kept.after);
  if (!before || !after) return null;
  const threads = (Array.isArray(kept.threads) ? kept.threads : []).flatMap((t) => {
    const one = (t ?? {}) as { thread?: unknown; before?: unknown; after?: unknown };
    const b = sideOf(one.before);
    const a = sideOf(one.after);
    return typeof one.thread === 'string' && b && a
      ? [{ thread: one.thread, before: b, after: a }]
      : [];
  });
  return { before, after, ...(threads.length > 0 ? { threads } : {}) };
}
