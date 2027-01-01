import type { RunActivityKind, RunFacts } from '@forge/contracts/run-verdict';

/** No turn row, lease write, master answer, commit, checkout write or transcript growth for this long: a suspect (ISS-2136). */
export const SUSPECT_AFTER_MS = 45 * 60_000;
export const SUSPECT_ANSWER_MS = 30 * 60_000;

export type SilentRunVerdict =
  | { act: 'none' }
  | { act: 'clear' }
  | { act: 'suspect' }
  | { act: 'end' };

export function silentRunVerdict(args: {
  now: Date;
  lastSignAt: Date;
  suspectedAt: Date | null;
}): SilentRunVerdict {
  const { now, lastSignAt, suspectedAt } = args;
  if (suspectedAt) {
    if (lastSignAt.getTime() > suspectedAt.getTime()) return { act: 'clear' };
    return now.getTime() - suspectedAt.getTime() >= SUSPECT_ANSWER_MS
      ? { act: 'end' }
      : { act: 'none' };
  }
  return now.getTime() - lastSignAt.getTime() >= SUSPECT_AFTER_MS
    ? { act: 'suspect' }
    : { act: 'none' };
}

export type SignKind = RunActivityKind;

export type WorkSignKind = Extract<
  RunActivityKind,
  'commit' | 'checkout write' | 'transcript write'
>;

export interface Sign {
  at: Date | null;
  kind: SignKind;
}

export function latestSign(signs: Sign[]): { at: Date; kind: SignKind } | null {
  let best: { at: Date; kind: SignKind } | null = null;
  for (const s of signs) {
    if (s.at && (!best || s.at.getTime() > best.at.getTime())) best = { at: s.at, kind: s.kind };
  }
  return best;
}

export function signOfRow(row: Record<string, unknown>): { at: Date; kind: SignKind } | null {
  const at = (v: unknown): Date | null => (v ? new Date(String(v)) : null);
  return latestSign([
    { at: at(row.created_at), kind: 'declaration' },
    { at: at(row.started_at), kind: 'start' },
    { at: at(row.last_turn_at), kind: 'turn row' },
    { at: at(row.last_lease_at), kind: 'lease write' },
    { at: at(row.last_renewal_at), kind: 'lease renewal' },
    { at: at(row.answered_at), kind: 'master answer' },
    { at: at(row.work_at), kind: (row.work_kind as WorkSignKind | null) ?? 'commit' },
  ]);
}

export function noticeTarget(args: {
  declaringMasterUserId: string | null;
  creatorUserId: string | null;
}): { userId: string | null; fellBack: boolean } {
  if (args.declaringMasterUserId) return { userId: args.declaringMasterUserId, fellBack: false };
  return { userId: args.creatorUserId, fellBack: true };
}

export const WORK_SIGN_EVERY_MS = 60_000;

export function workSignOf(f: RunFacts, now: Date): { at: Date; kind: WorkSignKind } | null {
  const ago = (ms: number | null | undefined) =>
    ms === null || ms === undefined ? null : new Date(now.getTime() - ms);
  const sign = latestSign([
    { at: ago(f.worktree?.commitAgoMs), kind: 'commit' },
    { at: ago(f.worktree?.changedAgoMs), kind: 'checkout write' },
    {
      at: f.transcript.kind === 'written' ? ago(f.transcript.agoMs) : null,
      kind: 'transcript write',
    },
  ]);
  return sign as { at: Date; kind: WorkSignKind } | null;
}

export function progressOf(
  f: RunFacts,
): { unpushedCommits: number | null; changedFiles: number | null } | null {
  const w = f.worktree;
  if (!w || (w.unpushedCommits === undefined && w.changedFiles === undefined)) return null;
  return { unpushedCommits: w.unpushedCommits ?? null, changedFiles: w.changedFiles ?? null };
}
