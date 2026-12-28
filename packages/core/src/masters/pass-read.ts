// ISS-2283: a pass keeps the digest it read, so a wake waits for news (FB-1507) and idle passes stretch it (ISS-2223 c2).

import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { addedSince } from './work-lines.js';
import { workLinesAt } from './work-lines-seen.js';

export const NO_ACTION_PASSES = 3;
const rowsOf = <T>(r: unknown) => [...(r as Iterable<T>)];
const BASE_SECONDS = 60 * 60;
const MAX_SECONDS = 8 * BASE_SECONDS;
const PASSES_READ = 8;

// a person's line is never held behind a stretched interval
const PERSON_LINES = ['answer:', 'room-ask:', 'room-unhandled:', 'case:', 'park-answer:'];

export interface FinishedPass {
  readDigest: string | null;
  endedAt: Date;
  finished: boolean;
  dispatched: boolean;
}

export interface PassesQuiet {
  sincePass: number | null;
  personWaits: boolean;
  noAction: number;
  interval: { seconds: number; endsAt: string; leftSeconds: number } | null;
}

export async function finishedPasses(projectId: string): Promise<FinishedPass[]> {
  const rows = rowsOf<{
    read_digest: string | null;
    ended_at: string | Date;
    finished: boolean;
    dispatched: boolean;
  }>(
    await db.execute(sql`
      SELECT read_digest, ended_at, cardinality(dispatched) > 0 AS dispatched,
             (refusal IS NULL AND close_reason = 'turn_ended') AS finished
        FROM master_passes
       WHERE project_id = ${projectId} AND ended_at IS NOT NULL
       ORDER BY started_at DESC
       LIMIT ${PASSES_READ}`),
  );
  return rows.map((r) => ({
    readDigest: r.read_digest,
    endedAt: new Date(r.ended_at),
    finished: r.finished,
    dispatched: r.dispatched,
  }));
}

export function lengthenedSeconds(noAction: number): number | null {
  if (noAction < NO_ACTION_PASSES) return null;
  return Math.min(MAX_SECONDS, BASE_SECONDS * 2 ** (noAction - NO_ACTION_PASSES));
}

export interface WorkNow {
  lines: readonly string[];
  quiet: ReadonlySet<string>;
  at?: Date;
}

export function quietOf(
  passes: readonly FinishedPass[],
  linesOf: ReadonlyMap<string, readonly string[] | null>,
  now: WorkNow,
): PassesQuiet {
  const read = (p: FinishedPass | undefined) => (p?.readDigest ? linesOf.get(p.readDigest) : null);
  const newest = passes[0]?.finished ? read(passes[0]) : null;
  const added = newest ? [...addedSince(newest, now.lines)].filter((l) => !now.quiet.has(l)) : null;
  let noAction = 0;
  for (const [i, pass] of passes.entries()) {
    const before = read(pass);
    const after = i === 0 ? now.lines : read(passes[i - 1]);
    if (!pass.finished || pass.dispatched || !before || !after) break;
    const still = new Set(after);
    if (!before.every((l) => still.has(l))) break;
    noAction += 1;
  }
  const seconds = lengthenedSeconds(noAction);
  const last = passes[0];
  const ends = seconds !== null && last ? last.endedAt.getTime() + seconds * 1000 : null;
  const at = (now.at ?? new Date()).getTime();
  return {
    sincePass: added?.length ?? null,
    personWaits: (added ?? []).some((l) => PERSON_LINES.some((p) => l.startsWith(p))),
    noAction,
    interval:
      seconds !== null && ends !== null
        ? {
            seconds,
            endsAt: new Date(ends).toISOString(),
            leftSeconds: Math.max(0, Math.ceil((ends - at) / 1000)),
          }
        : null,
  };
}

export async function passesQuiet(
  projectId: string,
  now: WorkNow,
  deps: {
    passes: typeof finishedPasses;
    linesAt: typeof workLinesAt;
  } = { passes: finishedPasses, linesAt: workLinesAt },
): Promise<PassesQuiet> {
  const passes = await deps.passes(projectId);
  const digests = [...new Set(passes.flatMap((p) => (p.readDigest ? [p.readDigest] : [])))];
  const lines = await Promise.all(digests.map((d) => deps.linesAt(projectId, d)));
  return quietOf(passes, new Map(digests.map((d, i) => [d, lines[i] ?? null])), now);
}

export async function stampPassRead(sessionId: string, digest: string): Promise<void> {
  await db.execute(sql`
    UPDATE master_passes SET read_digest = ${digest}
     WHERE master_session_id = ${sessionId} AND ended_at IS NULL AND read_digest IS NULL`);
}

export function withInterval<W extends { nudge: string; owedLine: string }>(
  work: W,
  quiet: PassesQuiet | undefined,
): W {
  const i = quiet?.interval;
  if (!quiet || !i) return work;
  const said = ` Your last ${quiet.noAction} passes took no action: each dispatched nothing and left every line it read owed. So Forge lengthened the interval before your next wake to ${Math.floor(i.seconds / 60)} minutes after your last pass, and wakes you on new owed lines no sooner; with nothing new you are not woken at all. An issue to build, a job waiting, or a person's answer, message or case still wakes you at once. Act on what is owed, or record on each row what it waits on (a decision with a date to come or a condition), and the interval ends with your next pass that acts.`;
  return {
    ...work,
    nudge: work.nudge === '' ? '' : `${work.nudge}${said}`,
    owedLine: `${work.owedLine}${said}`,
  };
}
