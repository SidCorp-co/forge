// What the semantic judge keeps and how the owner calibrates it (ISS-1534, ISS-1540; owner ruling
// 2026-12-04, REQ-117). A reading per reply and test is stored with its reason, never the reply's words
// (`support_semantic_verdicts`). The owner labels replies per test (`support_judge_labels`); a calibration
// run measures the judge's agreement with those labels per test and stores it, and the owner accepts a
// run by a recorded act. `judgeMayReopen` is true only while the LATEST run is accepted: a newer run, made
// on newer labels, takes the acceptance away until the owner accepts it again, and with no run at all the
// judge only observes and warns. The owner has supplied no labels yet: nothing here invents one.
//
// A verdict is kept per reply AND the version of the judge text that read it (ISS-1566): a changed text
// reads a reply again and the old verdict stays, and the daily findings, the calibration and the state
// read the verdicts of the current text alone. The calibrated figure is the whole reply (any test fail =
// fail, as the owner labels a reply as a whole); the four tests are its reasons.

import type { SupportRefusalCode } from '@forge/contracts/support';
import {
  type JudgeAgreement,
  type JudgeAgreements,
  type JudgeCalibrationView,
  type JudgeStateView,
  SEMANTIC_TEST_NAMES,
  type SemanticReadings,
  type SemanticTest,
  wholeVerdictOf,
} from '@forge/contracts/support-judge';
import { and, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { supportActions, supportRooms } from '../db/schema-support.js';
import {
  supportJudgeCalibrations,
  supportJudgeLabels,
  supportSemanticVerdicts,
} from '../db/schema-support-judge.js';
import {
  JUDGE_SYSTEM,
  type JudgeModel,
  judgeReplyText,
  judgeTextVersion,
} from './semantic-judge.js';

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
  version: string,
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
        sql`not exists (select 1 from support_semantic_verdicts v where v.reply_action_id = ${supportActions.id} and v.text_version = ${version})`,
      ),
    )
    .orderBy(supportActions.createdAt)
    .limit(limit);
}

async function keep(
  projectId: string,
  r: ReplyToJudge,
  readings: SemanticReadings,
  model: string,
  version: string,
) {
  await db
    .insert(supportSemanticVerdicts)
    .values({
      projectId,
      replyActionId: r.id,
      room: r.room,
      repliedAt: r.at,
      verdicts: readings,
      textVersion: version,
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
  system: string = JUDGE_SYSTEM,
): Promise<JudgeRun> {
  const run: JudgeRun = { judged: 0, unjudged: [] };
  const version = judgeTextVersion(system);
  for (const r of await unjudgedReplies(projectId, since, until, limit, version)) {
    const read = await judgeReplyText({ text: r.text, pictures: r.pictures }, model, system);
    if (!read.ok) {
      run.unjudged.push({ replyId: r.id, why: read.why });
      continue;
    }
    await keep(projectId, r, read.readings, read.model, version);
    run.judged += 1;
  }
  return run;
}

const asReadings = (v: unknown) => v as SemanticReadings;

/** The readings the current judge text kept for the project's replies over `[since, until)`. */
export async function readVerdicts(
  projectId: string,
  since: Date,
  until: Date,
  system: string = JUDGE_SYSTEM,
): Promise<StoredVerdict[]> {
  const rows = await db
    .select()
    .from(supportSemanticVerdicts)
    .where(
      and(
        eq(supportSemanticVerdicts.projectId, projectId),
        eq(supportSemanticVerdicts.textVersion, judgeTextVersion(system)),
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

/**
 * Whether the judge may reopen an issue: the project's latest calibration run is accepted by the owner AND
 * measured the judge text now served. A new text takes the acceptance away until it is measured and accepted.
 */
export async function judgeMayReopen(
  projectId: string,
  system: string = JUDGE_SYSTEM,
): Promise<boolean> {
  const latest = await latestCalibration(projectId);
  return Boolean(latest?.acceptedAt) && latest?.textVersion === judgeTextVersion(system);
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

const share = (n: number, agree: number): JudgeAgreement => ({
  n,
  agree,
  rate: n === 0 ? null : agree / n,
});

/**
 * The whole-reply agreement, the calibrated figure: the owner's verdict on a reply is a fail when any
 * test he labelled for it failed, else a pass; the judge's is read the same way over those tests. A
 * labelled reply the judge has not read counts in none.
 */
export function wholeAgreementOf(
  labels: readonly { replyId: string; test: SemanticTest; verdict: 'pass' | 'fail' }[],
  readings: ReadonlyMap<string, SemanticReadings>,
): JudgeAgreement {
  const byReply = new Map<string, { test: SemanticTest; verdict: 'pass' | 'fail' }[]>();
  for (const l of labels) byReply.set(l.replyId, [...(byReply.get(l.replyId) ?? []), l]);
  let n = 0;
  let agree = 0;
  for (const [replyId, mine] of byReply) {
    const read = readings.get(replyId);
    if (!read) continue;
    const owner = wholeVerdictOf(
      Object.fromEntries(mine.map((l) => [l.test, { verdict: l.verdict }])),
    );
    const judge = wholeVerdictOf(read, [...new Set(mine.map((l) => l.test))]);
    n += 1;
    if (owner === judge) agree += 1;
  }
  return share(n, agree);
}

const view = (r: typeof supportJudgeCalibrations.$inferSelect): JudgeCalibrationView => ({
  id: r.id,
  whole: (r.wholeAgreement as JudgeAgreement | null) ?? null,
  agreement: r.agreement as JudgeAgreements,
  textVersion: r.textVersion,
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
  system: string = JUDGE_SYSTEM,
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
  const version = judgeTextVersion(system);
  const held = new Set(
    (
      await db
        .select({ id: supportSemanticVerdicts.replyActionId })
        .from(supportSemanticVerdicts)
        .where(
          and(
            inArray(supportSemanticVerdicts.replyActionId, ids),
            eq(supportSemanticVerdicts.textVersion, version),
          ),
        )
    ).map((r) => r.id),
  );
  const unjudged: { replyId: string; why: string }[] = [];
  for (const id of ids.filter((i) => !held.has(i))) {
    const reply = await replyOf(projectId, id);
    if (!reply) {
      unjudged.push({ replyId: id, why: 'the reply is no longer on record' });
      continue;
    }
    const read = await judgeReplyText(
      { text: reply.text, pictures: reply.pictures },
      model,
      system,
    );
    if (!read.ok) {
      unjudged.push({ replyId: id, why: read.why });
      continue;
    }
    await keep(projectId, reply, read.readings, read.model, version);
  }
  const rows = await db
    .select()
    .from(supportSemanticVerdicts)
    .where(
      and(
        inArray(supportSemanticVerdicts.replyActionId, ids),
        eq(supportSemanticVerdicts.textVersion, version),
      ),
    );
  const readings = new Map(rows.map((r) => [r.replyActionId, asReadings(r.verdicts)]));
  const agreement = agreementOf(labels, readings);
  const whole = wholeAgreementOf(labels, readings);
  const samples = SEMANTIC_TEST_NAMES.reduce((n, t) => n + agreement[t].n, 0);
  const [saved] = await db
    .insert(supportJudgeCalibrations)
    .values({ projectId, agreement, wholeAgreement: whole, textVersion: version, samples })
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
export async function readJudgeState(
  projectId: string,
  system: string = JUDGE_SYSTEM,
): Promise<JudgeStateView> {
  const version = judgeTextVersion(system);
  const current = and(
    eq(supportSemanticVerdicts.projectId, projectId),
    eq(supportSemanticVerdicts.textVersion, version),
  );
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
    .where(current);
  const recent = await db
    .select()
    .from(supportSemanticVerdicts)
    .where(current)
    .orderBy(desc(supportSemanticVerdicts.repliedAt))
    .limit(20);
  return {
    mode: latest?.acceptedAt && latest.textVersion === version ? 'may_reopen' : 'observe_warn',
    textVersion: version,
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
