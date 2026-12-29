import {
  RUN_ISSUE_STATUSES_METADATA_KEY,
  RUN_LENT_METADATA_KEY,
  RUN_REPORT_UNHELD_METADATA_KEY,
  RUN_REQUIREMENT_METADATA_KEY,
  RUN_SESSION_KIND,
  readReviewRun,
  runRequirementsOf,
} from '@forge/contracts/agent-sessions';
import type { IssueStatus } from '@forge/contracts/issue-machine';
import type { WorkStep } from '@forge/contracts/issue-vocabulary';
import { readHoldState } from '../jobs/index.js';
import { formatIssueRef } from '../lib/issue-ref.js';
import { runWorkIssue } from '../lib/run-work.js';
import { readRunFailure } from '../pipeline/index.js';
import {
  type BaseRun,
  date,
  must,
  type Row,
  readTables,
  seqOf,
  str,
  type Tables,
} from './facts-read.js';
import type { RunFacts } from './standing-types.js';

export { BASE_COLUMNS, type BaseRun, MASTER_RUN_SQL, RUN_SCOPE_SQL } from './facts-read.js';

type Display = (key: string) => string;

function metadataObject(m: unknown): Record<string, unknown> {
  return m && typeof m === 'object' && !Array.isArray(m) ? (m as Record<string, unknown>) : {};
}

const device = (id: unknown, name: unknown) =>
  id && name !== null && name !== undefined ? { id: String(id), name: String(name) } : null;

function adminOnly(steps: unknown): boolean {
  if (!Array.isArray(steps) || steps.length === 0) return false;
  const last = steps[steps.length - 1] as { options?: Array<{ authority?: string }> };
  const options = Array.isArray(last?.options) ? last.options : [];
  return options.length > 0 && options.every((o) => o.authority === 'admin');
}

/** Each issue's moves in the order read, their times parsed once a read (ISS-1070 r9). */
const movesIndex = new WeakMap<Row[], Map<string, { at: number; to: IssueStatus }[]>>();
function movesByIssue(moves: Row[]): Map<string, { at: number; to: IssueStatus }[]> {
  let held = movesIndex.get(moves);
  if (!held) {
    held = new Map();
    for (const m of moves) {
      const id = String(m.entity_id);
      const move = { at: must(m.created_at).getTime(), to: String(m.to_status) as IssueStatus };
      const own = held.get(id);
      if (own) own.push(move);
      else held.set(id, [move]);
    }
    movesIndex.set(moves, held);
  }
  return held;
}

// where each carried issue stood when the run ended: its last kernel transition inside the run's window,
// else the status the run opened it at, which nothing has moved since
function issueStatusesOf(b: BaseRun, t: Tables, keys: string[], display: Display, end: Date) {
  const opening = metadataObject(metadataObject(b.metadata)[RUN_ISSUE_STATUSES_METADATA_KEY]);
  const start = must(b.started_at).getTime();
  const openingStatuses: Record<string, string> = {};
  const endStatuses: Record<string, IssueStatus> = {};
  const landedAt: Record<string, Date> = {};
  for (const canonical of keys) {
    const n = seqOf(canonical);
    const row = n === null ? undefined : t.issueBySeq.get(n);
    if (!row) continue;
    const key = display(canonical);
    const opened = str(opening[canonical]);
    if (opened) openingStatuses[key] = opened;
    // a change-request project's local stamp is no landing (`issues/host-landing.ts:landedSql`)
    const merged = row.landed === true ? date(row.merged_at) : null;
    if (merged && merged.getTime() >= start && merged.getTime() <= end.getTime()) {
      landedAt[key] = merged;
    }
    const moves = (movesByIssue(t.issueMoves).get(String(row.id)) ?? []).filter(
      (m) => m.at >= start && m.at <= end.getTime(),
    );
    const last = moves[moves.length - 1];
    if (last) endStatuses[key] = last.to;
    else if (opened) endStatuses[key] = opened as IssueStatus;
  }
  return { openingStatuses, endStatuses, landedAt };
}

// each carried issue's status as its row stands now, which a live run's standing reads (ISS-576)
function statusesNow(t: Tables, keys: string[], display: Display): Record<string, IssueStatus> {
  const now: Record<string, IssueStatus> = {};
  for (const canonical of keys) {
    const n = seqOf(canonical);
    const row = n === null ? undefined : t.issueBySeq.get(n);
    if (row) now[display(canonical)] = String(row.status) as IssueStatus;
  }
  return now;
}

function workOf(t: Tables, keys: string[], prefix: string | null): RunFacts['work'] {
  return keys.flatMap((canonical) => {
    const n = seqOf(canonical);
    const row = n === null ? undefined : t.issueBySeq.get(n);
    return row ? [runWorkIssue(prefix, { iss_seq: n, title: row.title, parent: row.parent })] : [];
  });
}

// the idle-issues sweep's finding on the issue (`pipeline/idle-issues.ts:StrandRecord`); a record that
// names no time or reason is not one this read can stand a stuck rule on
function strandOf(raw: unknown): { at: Date; status: string; reason: string } | null {
  const r = metadataObject(raw);
  const at = str(r.at);
  const reason = str(r.reason);
  if (!at || !reason || Number.isNaN(Date.parse(at))) return null;
  return { at: new Date(at), status: str(r.status) ?? 'unknown', reason };
}

function sessionFacts(s: Row | undefined, lane: string): RunFacts['session'] {
  if (!s || lane !== RUN_SESSION_KIND) return null;
  return {
    id: String(s.id),
    status: String(s.status),
    runtimeState: str(s.runtime_state),
    failureReason: str(s.failure_reason),
    failureDetail: str(s.failure_detail),
    lastHeartbeatAt: date(s.last_heartbeat_at),
    startedAt: date(s.started_at),
    createdAt: must(s.created_at),
    updatedAt: must(s.updated_at),
    device: device(s.device_id, s.device_name),
    name: str(s.name),
    runName: str(s.run_name),
  };
}

function jobFacts(j: Row | undefined): RunFacts['job'] {
  if (!j) return null;
  return {
    id: String(j.id),
    type: String(j.type),
    status: String(j.status),
    heldBy: str(j.held_by),
    heldAt: date(j.held_at),
    hold: j.hold ? readHoldState({ __hold: j.hold }) : null,
    required: (j.required as Record<string, unknown> | null) ?? {},
    retryAfterAt: date(j.retry_after_at),
    failureReason: str(j.failure_reason),
    queuedAt: must(j.queued_at),
    dispatchedAt: date(j.dispatched_at),
    ackedAt: date(j.acked_at),
    finishedAt: date(j.finished_at),
    device: device(j.device_id, j.device_name),
    agentSessionId: str(j.agent_session_id),
    sessionBeat: date(j.session_beat),
    sessionFailureReason: str(j.session_failure_reason),
    sessionFailureDetail: str(j.session_failure_detail),
    sessionStatus: str(j.session_status),
    sessionRuntimeState: str(j.session_runtime_state),
    sessionStartedAt: date(j.session_started_at),
    sessionUpdatedAt: date(j.session_updated_at),
    sessionCreatedAt: date(j.session_created_at),
    sessionDispatchedAt: date(j.session_dispatched_at),
    sessionKind: str(j.session_kind),
    lastProgressAt: date(j.job_last_progress_at),
    sessionHeartbeatReaped: j.session_heartbeat_reaped === true,
    sessionHeartbeatBeat: date(j.session_heartbeat_beat),
    hasEvents: j.job_has_events === true,
    hasResult: j.job_has_result === true,
  };
}

function questionFacts(
  t: Tables,
  sessionIds: (string | null)[],
  primary: Row | null,
  prefix: string | null,
): RunFacts['question'] {
  const own = sessionIds.filter((id): id is string => id !== null);
  const mine = t.questions.find((x) => {
    const sid = str(x.agent_session_id);
    return sid !== null && own.includes(sid);
  });
  const onIssue = primary
    ? t.questions.find((x) => str(x.issue_id) === String(primary.id))
    : undefined;
  const question = mine ?? onIssue;
  if (!question) return null;
  return {
    id: String(question.id),
    createdAt: must(question.created_at),
    admin: adminOnly(question.steps),
    issueKey:
      primary && str(question.issue_id) === String(primary.id)
        ? formatIssueRef(prefix, Number(primary.iss_seq))
        : null,
  };
}

function paneDialogOf(raw: unknown): { text: string; seenAt: Date } | null {
  if (!raw || typeof raw !== 'object') return null;
  const d = raw as { text?: unknown; seenAt?: unknown };
  if (typeof d.text !== 'string' || typeof d.seenAt !== 'string') return null;
  return { text: d.text, seenAt: new Date(d.seenAt) };
}

function masterFacts(t: Tables, masterId: string | null, took: Date) {
  if (!masterId) return { master: null, pass: null };
  const m = t.masterById.get(masterId);
  const pass = t.passes.find(
    (p) =>
      String(p.master_session_id) === masterId &&
      must(p.started_at).getTime() <= took.getTime() &&
      (p.ended_at === null || must(p.ended_at).getTime() >= took.getTime()),
  );
  return {
    master: {
      sessionId: masterId,
      name: m ? str(m.name) : null,
      live: m?.live === true,
      lastBeatAt: m ? date(m.last_beat) : null,
      dialog: paneDialogOf(m?.pane_dialog),
    },
    pass: pass
      ? { id: String(pass.id), verb: String(pass.verb), startedAt: must(pass.started_at) }
      : null,
  };
}

function runPart(b: BaseRun, lane: RunFacts['run']['rawLane'], t: Tables): RunFacts['run'] {
  const phase = t.phases.find((p) => String(p.run_id) === b.id);
  return {
    id: b.id,
    projectId: b.project_id,
    rawLane: lane,
    status: b.status,
    startedAt: must(b.started_at),
    finishedAt: date(b.finished_at),
    updatedAt: must(b.updated_at),
    currentStep: b.current_step,
    openPhase: str(phase?.phase) ?? undefined,
    pauseReason: str(metadataObject(b.metadata).pauseReason),
    releaseVersion: b.release_version,
    boxRunId: str(metadataObject(b.metadata).boxRunId) ?? null,
    declarationRefusal: declarationRefusalOf(metadataObject(b.metadata).declarationRefusal),
    review: reviewOf(b.metadata),
    failure: readRunFailure(b.metadata),
    lent: str(metadataObject(b.metadata)[RUN_LENT_METADATA_KEY]),
    reportUnheld: strings(metadataObject(b.metadata)[RUN_REPORT_UNHELD_METADATA_KEY]),
    about: aboutOf(b),
  };
}

const strings = (raw: unknown): string[] =>
  Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string') : [];

function aboutOf(b: BaseRun): NonNullable<RunFacts['run']['about']> {
  const m = metadataObject(b.metadata);
  const acts = m.source === 'steward' && Array.isArray(m.acts) ? m.acts : [];
  return {
    role: str(m.role),
    stewardActs: acts.map(String),
    schedule: str(b.schedule_title),
    requirements: runRequirementsOf(m[RUN_REQUIREMENT_METADATA_KEY]),
  };
}

function reviewOf(metadata: unknown): NonNullable<RunFacts['run']['review']> | null {
  const review = readReviewRun(metadata);
  return review ? { ...review, expiresAt: new Date(review.expiresAt) } : null;
}

function declarationRefusalOf(raw: unknown): RunFacts['run']['declarationRefusal'] {
  const r = metadataObject(raw);
  const code = str(r.code);
  const gate = str(r.gate);
  const at = str(r.at);
  if (!code || !gate || !at || Number.isNaN(Date.parse(at))) return null;
  return {
    code,
    gate,
    detail: str(r.detail) ?? '',
    at: new Date(at),
    attempts: Number(r.attempts) || 1,
  };
}

function factsOf(
  b: BaseRun,
  t: Tables,
  prefix: string | null,
  display: Display,
  now: Date,
): RunFacts {
  const { lane, keys } = t.groups.get(b.id) ?? { lane: 'system' as const, keys: [] };
  const s = t.sessionByRun.get(b.id);
  const j = t.jobByRun.get(b.id);
  const primarySeq = b.iss_seq ?? (keys[0] ? seqOf(keys[0]) : null);
  const primary = primarySeq !== null ? (t.issueBySeq.get(primarySeq) ?? null) : null;
  const sessionFlip = s ? (t.sessionFlips.get(String(s.id)) ?? null) : null;
  const end = date(b.finished_at) ?? sessionFlip?.at ?? now;
  const ledger = s ? t.ledgerBySession.get(String(s.id)) : undefined;
  const masterId = (s ? str(s.parent_session_id) : null) ?? (j ? str(j.held_by) : null);
  const took = (j ? date(j.held_at) : null) ?? must(b.started_at);
  const approval = t.approvals.find((a) => String(a.run_id) === b.id);
  const release = t.releases.find((r) => String(r.run_id) === b.id);
  const attempt = t.attempts.get(b.id);
  const live = t.liveness.get(b.id);
  return {
    run: runPart(b, lane, t),
    issue: primary
      ? {
          id: String(primary.id),
          key: formatIssueRef(prefix, Number(primary.iss_seq)),
          title: String(primary.title),
          status: primary.status as IssueStatus,
          statusSince: date(primary.status_since),
          strand: strandOf(primary.strand),
        }
      : null,
    issues: keys.map(display),
    work: workOf(t, keys, prefix),
    statuses: statusesNow(t, keys, display),
    ...issueStatusesOf(b, t, keys, display, end),
    workState: primary
      ? {
          step: (str(primary.step) as WorkStep | null) ?? null,
          stepStartedAt: date(primary.step_started_at),
          lease: primary.lease ?? null,
        }
      : null,
    session: sessionFacts(s, lane),
    job: jobFacts(j),
    liveJobs: live?.liveJobs ?? 0,
    lastBeatAt: date(live?.beat ?? null),
    ledger: ledger
      ? {
          incarnation: String(ledger.incarnation),
          work: String(ledger.work),
          blockerKind: str(ledger.blocker_kind),
          waitingOn: str(ledger.waiting_on),
          observedAt: must(ledger.observed_at),
          worktreePath: str(ledger.worktree_path),
        }
      : null,
    fleetKeys: t.leases
      .filter((k) => String(k.run_id) === b.id)
      .map((k) => ({
        issueKey: display(String(k.issue_key)),
        sessionId: String(k.session_id),
        acquiredAt: must(k.acquired_at),
      })),
    deployLocks: t.locks
      .filter((l) => String(l.run_id) === b.id)
      .map((l) => ({
        environment: String(l.environment),
        subject: String(l.subject),
        acquiredAt: must(l.acquired_at),
        expiresAt: must(l.expires_at),
        reclaimedFromRunId: str(l.reclaimed_from_run_id),
        held: true,
      })),
    lockRefusals: t.lockRefusals
      .filter((r) => String(r.run_id) === b.id)
      .map((r) => ({
        environment: String(r.environment),
        holderRunId: str(r.holder_run_id),
        holderSubject: str(r.holder_subject),
        holderAcquiredAt: date(r.holder_acquired_at),
        refusedUntil: date(r.refused_until),
        refusedAt: must(r.refused_at),
      })),
    question: questionFacts(
      t,
      [s ? String(s.id) : null, j ? str(j.agent_session_id) : null],
      primary,
      prefix,
    ),
    approval: approval
      ? { id: String(approval.id), requestedAt: must(approval.requested_at) }
      : null,
    releaseAttempt: release
      ? {
          stage: String(release.stage),
          verdict: str(release.verdict),
          startedAt: must(release.started_at),
        }
      : null,
    runFlip: t.runFlips.get(b.id) ?? null,
    sessionFlip,
    ...masterFacts(t, masterId, took),
    attempt: attempt
      ? { n: attempt.n, retryOf: attempt.retryOf, of: display(attempt.workKey) }
      : null,
  };
}

export async function gatherFacts(prefix: string | null, base: BaseRun[]): Promise<RunFacts[]> {
  if (base.length === 0) return [];
  const tablesOf = await readTables(base);
  const display: Display = (key) => {
    const n = seqOf(key);
    return n === null ? key : formatIssueRef(prefix, n);
  };
  const now = new Date();
  return base.map((b) => factsOf(b, tablesOf(b.id), prefix, display, now));
}
