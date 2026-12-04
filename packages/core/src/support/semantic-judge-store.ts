// What the semantic judge keeps and how the owner calibrates it (ISS-1534, ISS-1540; owner ruling
// 2026-12-04, REQ-117). A reading per reply and test is stored with its reason, never the reply's words
// (`support_semantic_verdicts`). The owner labels replies per test (`support_judge_labels`); a calibration
// run measures the judge's agreement with those labels per test and stores it, and the owner accepts a
// run by a recorded act. `judgeMayReopen` is true only while the LATEST run is accepted: a newer run, made
// on newer labels, takes the acceptance away until the owner accepts it again, and with no run at all the
// judge only observes and warns. The owner has supplied no labels yet: nothing here invents one.

import type { SupportRefusalCode } from '@forge/contracts/support';
import {
  type JudgeAgreements,
  type JudgeCalibrationView,
  type JudgeStateView,
  SEMANTIC_TEST_NAMES,
  type SemanticReadings,
  type SemanticTest,
} from '@forge/contracts/support-judge';
import { and, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import {
  supportJudgeCalibrations,
  supportJudgeLabels,
  supportSemanticVerdicts,
} from '../db/schema-support-judge.js';
import { type JudgeModel, judgeReplyText } from './semantic-judge.js';

/** The rooms the users read: a support group and a channel agent's group, never an operations room. */
const USER_ROOM_KINDS = ['support', 'agent'] as const;

/** The replies one project's daily run reads, at most: the model's cost is bounded, and a rest waits for the next day. */
export const JUDGE_DAILY_MAX = 40;

export interface StoredVerdict {
  replyId: string;
  room: string;
  repliedAt: Date;
  readings: SemanticReadings;
}

interface ReplyToJudge {
  id: string;
  room: string;
  at: Date;
  text: string;
  pictures: number;
}

const replySelect = {
  id: supportActions.id,
  room: supportRooms.rid,
  at: supportActions.createdAt,
  text: sql<string>`coalesce(${supportActions.input}->>'text', '')`,
  pictures: sql<number>`(case when jsonb_typeof(${supportActions.input}->'shots') = 'array' then jsonb_array_length(${supportActions.input}->'shots') else 0 end)::int`,
};

/** Replies of a project's user rooms over `[since, until)` the judge has not read, oldest first, at most `limit`. */
async function unjudgedReplies(
  projectId: string,
  since: Date,
  until: Date,
  limit: number,
): Promise<ReplyToJudge[]> {
  return db
    .select(replySelect)
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportActions.projectId, projectId),
        eq(supportActions.kind, 'reply'),
        inArray(supportRooms.kind, [...USER_ROOM_KINDS]),
        gte(supportActions.createdAt, since),
        lt(supportActions.createdAt, until),
        sql`not exists (select 1 from support_semantic_verdicts v where v.reply_action_id = ${supportActions.id})`,
      ),
    )
    .orderBy(supportActions.createdAt)
    .limit(limit);
}

async function keep(projectId: string, r: ReplyToJudge, readings: SemanticReadings, model: string) {
  await db
    .insert(supportSemanticVerdicts)
    .values({
      projectId,
      replyActionId: r.id,
      room: r.room,
      repliedAt: r.at,
      verdicts: readings,
      model,
    })
    .onConflictDoNothing();
}

export interface JudgeRun {
  judged: number;
  /** Replies the model could not read: each with why. A failed read is said, never counted as a pass. */
  unjudged: { replyId: string; why: string }[];
}

/** Reads each reply of the window not yet read, keeps the readings, and says what it could not read. */
export async function judgeWindow(
  projectId: string,
  since: Date,
  until: Date,
  model?: JudgeModel,
  limit: number = JUDGE_DAILY_MAX,
): Promise<JudgeRun> {
  const run: JudgeRun = { judged: 0, unjudged: [] };
  for (const r of await unjudgedReplies(projectId, since, until, limit)) {
    const read = await judgeReplyText({ text: r.text, pictures: r.pictures }, model);
    if (!read.ok) {
      run.unjudged.push({ replyId: r.id, why: read.why });
      continue;
    }
    await keep(projectId, r, read.readings, read.model);
    run.judged += 1;
  }
  return run;
}

const asReadings = (v: unknown) => v as SemanticReadings;

/** The readings kept for the project's replies over `[since, until)`. */
export async function readVerdicts(
  projectId: string,
  since: Date,
  until: Date,
): Promise<StoredVerdict[]> {
  const rows = await db
    .select()
    .from(supportSemanticVerdicts)
    .where(
      and(
        eq(supportSemanticVerdicts.projectId, projectId),
        gte(supportSemanticVerdicts.repliedAt, since),
        lt(supportSemanticVerdicts.repliedAt, until),
      ),
    );
  return rows.map((r) => ({
    replyId: r.replyActionId,
    room: r.room,
    repliedAt: r.repliedAt,
    readings: asReadings(r.verdicts),
  }));
}

/** The latest calibration run of the project, or null with none. */
async function latestCalibration(projectId: string) {
  const [row] = await db
    .select()
    .from(supportJudgeCalibrations)
    .where(eq(supportJudgeCalibrations.projectId, projectId))
    .orderBy(desc(supportJudgeCalibrations.computedAt))
    .limit(1);
  return row ?? null;
}

/** Whether the judge may reopen an issue: the project's latest calibration run is accepted by the owner. */
export async function judgeMayReopen(projectId: string): Promise<boolean> {
  return Boolean((await latestCalibration(projectId))?.acceptedAt);
}

export type Refusal = { code: SupportRefusalCode; message: string };

/** A project's reply the owner may label: a reply row in a room its users read. */
async function replyOf(projectId: string, replyId: string): Promise<ReplyToJudge | null> {
  const [r] = await db
    .select(replySelect)
    .from(supportActions)
    .innerJoin(supportRooms, eq(supportRooms.id, supportActions.roomId))
    .where(
      and(
        eq(supportActions.id, replyId),
        eq(supportActions.projectId, projectId),
        eq(supportActions.kind, 'reply'),
        inArray(supportRooms.kind, [...USER_ROOM_KINDS]),
      ),
    )
    .limit(1);
  return r ?? null;
}

/** The owner's verdict on a reply for a test: a later label of the same pair replaces the earlier one. */
export async function labelReply(p: {
  projectId: string;
  replyId: string;
  test: SemanticTest;
  verdict: 'pass' | 'fail';
  by: string;
}): Promise<{ ok: true } | { ok: false; refusal: Refusal }> {
  if (!(await replyOf(p.projectId, p.replyId))) {
    return {
      ok: false,
      refusal: {
        code: 'SUPPORT_JUDGE_REPLY_UNKNOWN',
        message: `reply ${p.replyId} is no reply of this project in a room its users read; label a reply by the replyId the semantic read lists it with`,
      },
    };
  }
  await db
    .insert(supportJudgeLabels)
    .values({
      projectId: p.projectId,
      replyActionId: p.replyId,
      test: p.test,
      ownerVerdict: p.verdict,
      labelledBy: p.by,
    })
    .onConflictDoUpdate({
      target: [supportJudgeLabels.replyActionId, supportJudgeLabels.test],
      set: { ownerVerdict: p.verdict, labelledBy: p.by, labelledAt: new Date() },
    });
  return { ok: true };
}

const emptyAgreements = (): JudgeAgreements =>
  Object.fromEntries(
    SEMANTIC_TEST_NAMES.map((t) => [t, { n: 0, agree: 0, rate: null }]),
  ) as JudgeAgreements;

/**
 * The judge's agreement with the owner's labels per test, from the labels and the readings of the
 * labelled replies: `n` labelled replies the judge read, `agree` where it gave the owner's verdict, `rate`
 * their share (null with none). A labelled reply the judge has not read counts in no test.
 */
export function agreementOf(
  labels: readonly { replyId: string; test: SemanticTest; verdict: 'pass' | 'fail' }[],
  readings: ReadonlyMap<string, SemanticReadings>,
): JudgeAgreements {
  const out = emptyAgreements();
  for (const l of labels) {
    const read = readings.get(l.replyId)?.[l.test];
    if (!read) continue;
    const a = out[l.test];
    a.n += 1;
    if (read.verdict === l.verdict) a.agree += 1;
  }
  for (const t of SEMANTIC_TEST_NAMES) {
    const a = out[t];
    a.rate = a.n === 0 ? null : a.agree / a.n;
  }
  return out;
}

const view = (r: typeof supportJudgeCalibrations.$inferSelect): JudgeCalibrationView => ({
  id: r.id,
  agreement: r.agreement as JudgeAgreements,
  samples: r.samples,
  computedAt: r.computedAt.toISOString(),
  acceptedAt: r.acceptedAt?.toISOString() ?? null,
  acceptedBy: r.acceptedBy,
});

/**
 * A calibration run: the judge reads each labelled reply it has not read yet, the agreement per test
 * is computed over the owner's labels and stored, not accepted. Refused by name with no label at all:
 * there is nothing to measure against, and no label is made up.
 */
export async function calibrate(
  projectId: string,
  model?: JudgeModel,
): Promise<
  | { ok: true; calibration: JudgeCalibrationView; unjudged: { replyId: string; why: string }[] }
  | { ok: false; refusal: Refusal }
> {
  const labels = (
    await db.select().from(supportJudgeLabels).where(eq(supportJudgeLabels.projectId, projectId))
  ).map((l) => ({
    replyId: l.replyActionId,
    test: l.test as SemanticTest,
    verdict: l.ownerVerdict as 'pass' | 'fail',
  }));
  if (labels.length === 0) {
    return {
      ok: false,
      refusal: {
        code: 'SUPPORT_JUDGE_NO_LABELS',
        message:
          'no reply is labelled for this project, so the semantic read has no owner verdict to be measured against; the owner labels replies per test first (POST /api/projects/:id/support/judge/labels)',
      },
    };
  }
  const ids = [...new Set(labels.map((l) => l.replyId))];
  const held = new Set(
    (
      await db
        .select({ id: supportSemanticVerdicts.replyActionId })
        .from(supportSemanticVerdicts)
        .where(inArray(supportSemanticVerdicts.replyActionId, ids))
    ).map((r) => r.id),
  );
  const unjudged: { replyId: string; why: string }[] = [];
  for (const id of ids.filter((i) => !held.has(i))) {
    const reply = await replyOf(projectId, id);
    if (!reply) {
      unjudged.push({ replyId: id, why: 'the reply is no longer on record' });
      continue;
    }
    const read = await judgeReplyText({ text: reply.text, pictures: reply.pictures }, model);
    if (!read.ok) {
      unjudged.push({ replyId: id, why: read.why });
      continue;
    }
    await keep(projectId, reply, read.readings, read.model);
  }
  const rows = await db
    .select()
    .from(supportSemanticVerdicts)
    .where(inArray(supportSemanticVerdicts.replyActionId, ids));
  const agreement = agreementOf(
    labels,
    new Map(rows.map((r) => [r.replyActionId, asReadings(r.verdicts)])),
  );
  const samples = SEMANTIC_TEST_NAMES.reduce((n, t) => n + agreement[t].n, 0);
  const [saved] = await db
    .insert(supportJudgeCalibrations)
    .values({ projectId, agreement, samples })
    .returning();
  return {
    ok: true,
    calibration: view(saved as typeof supportJudgeCalibrations.$inferSelect),
    unjudged,
  };
}

/**
 * The owner's acceptance of a run: the judge may reopen from now on. Refused by name for a run that is
 * not the latest (its labels are older than the newest run's), one already accepted, and one that
 * measured a test over no labelled reply (an unmeasured test cannot be accepted).
 */
export async function acceptCalibration(p: {
  projectId: string;
  calibrationId: string;
  by: string;
}): Promise<{ ok: true; calibration: JudgeCalibrationView } | { ok: false; refusal: Refusal }> {
  const [row] = await db
    .select()
    .from(supportJudgeCalibrations)
    .where(
      and(
        eq(supportJudgeCalibrations.id, p.calibrationId),
        eq(supportJudgeCalibrations.projectId, p.projectId),
      ),
    )
    .limit(1);
  if (!row) {
    return {
      ok: false,
      refusal: {
        code: 'SUPPORT_JUDGE_CALIBRATION_UNKNOWN',
        message: `calibration ${p.calibrationId} is no run of this project; read the state of the semantic read for the latest one`,
      },
    };
  }
  const latest = await latestCalibration(p.projectId);
  if (latest?.id !== row.id) {
    return {
      ok: false,
      refusal: {
        code: 'SUPPORT_JUDGE_CALIBRATION_STALE',
        message: `calibration ${row.id} is not the latest run (${latest?.id}); accept the latest, which measures the owner's newest labels`,
      },
    };
  }
  if (row.acceptedAt) {
    return {
      ok: false,
      refusal: {
        code: 'SUPPORT_JUDGE_CALIBRATION_ACCEPTED',
        message: `calibration ${row.id} was already accepted at ${row.acceptedAt.toISOString()}`,
      },
    };
  }
  const agreement = row.agreement as JudgeAgreements;
  const unmeasured = SEMANTIC_TEST_NAMES.filter((t) => agreement[t].n === 0);
  if (unmeasured.length > 0) {
    return {
      ok: false,
      refusal: {
        code: 'SUPPORT_JUDGE_CALIBRATION_UNMEASURED',
        message: `calibration ${row.id} measured no labelled reply for ${unmeasured.join(', ')}: label replies for each test, run a new calibration, then accept it`,
      },
    };
  }
  const [saved] = await db
    .update(supportJudgeCalibrations)
    .set({ acceptedAt: new Date(), acceptedBy: p.by })
    .where(eq(supportJudgeCalibrations.id, row.id))
    .returning();
  return { ok: true, calibration: view(saved as typeof supportJudgeCalibrations.$inferSelect) };
}

/** The agreement read: the mode, the latest run, the labels per test and the replies the judge has read. */
export async function readJudgeState(projectId: string): Promise<JudgeStateView> {
  const latest = await latestCalibration(projectId);
  const labelRows = await db
    .select({ test: supportJudgeLabels.test, n: sql<number>`count(*)::int` })
    .from(supportJudgeLabels)
    .where(eq(supportJudgeLabels.projectId, projectId))
    .groupBy(supportJudgeLabels.test);
  const labels = Object.fromEntries(SEMANTIC_TEST_NAMES.map((t) => [t, 0])) as Record<
    SemanticTest,
    number
  >;
  for (const l of labelRows) labels[l.test as SemanticTest] = l.n;
  const [{ n: judged } = { n: 0 }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(supportSemanticVerdicts)
    .where(eq(supportSemanticVerdicts.projectId, projectId));
  const recent = await db
    .select()
    .from(supportSemanticVerdicts)
    .where(eq(supportSemanticVerdicts.projectId, projectId))
    .orderBy(desc(supportSemanticVerdicts.repliedAt))
    .limit(20);
  return {
    mode: latest?.acceptedAt ? 'may_reopen' : 'observe_warn',
    latest: latest ? view(latest) : null,
    labels,
    judged,
    recent: recent.map((r) => ({
      replyId: r.replyActionId,
      room: r.room,
      repliedAt: r.repliedAt.toISOString(),
      readings: asReadings(r.verdicts),
    })),
  };
}
