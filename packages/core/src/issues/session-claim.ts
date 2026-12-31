/** Which run may write one issue's record, from `issue_work_state.lease` — NOT who holds the
 *  fleet's key (`issue_leases`). A wall clock, or the holder's heartbeat where it declared one. */

// naming -> packages/core/src/issues/issue-lease.ts — different questions, once the same
//   word `issue-lease`. Grepping either name must reach only one of them.

// contract -> github.com/SidCorp-co/forge-plugin:plugin/src/flow/lease.mjs — that file owns
//   the blob: `holder`, `renewedAt`, `minutes`, optional `stopped`, `heartbeat: { at,
//   everySeconds }` and `session` (the holder's session name, a string of 1 to 100 characters);
//   expiry `renewedAt + minutes`, any other shape `malformed`, report-only.
const LEASE_VERDICTS = ['none', 'live', 'shared', 'expired', 'abandoned', 'malformed'] as const;
export type LeaseVerdict = (typeof LEASE_VERDICTS)[number];

/** Periods a holder may miss; the floor under that against jitter; how far ahead a beat may be. */
const MISSED_BEATS = 3;
const MIN_SILENCE_MS = 60_000;
const FUTURE_BEAT_TOLERANCE_MS = 60_000;

function leaseSilenceToleranceMs(everySeconds: number): number {
  return Math.max(everySeconds * 1000 * MISSED_BEATS, MIN_SILENCE_MS);
}

/** The longest session name a lease may carry beside its holder id. */
const LEASE_SESSION_MAX = 100;

export interface LeaseReading {
  verdict: LeaseVerdict;
  holder: string | null;
  /** The holder's session the lease names, `null` where it names none. */
  session: string | null;
  expiresAt: Date | null;
  fanout: number;
  stopped: boolean;
  /** How long the holder has been quiet, `null` where no heartbeat was read to be quiet against. */
  silentMs: number | null;
  /** The silence a read heartbeat is allowed, `null` where no heartbeat was read. */
  toleranceMs: number | null;
  detail: string;
}

export function leaseHolderOf(lease: unknown): string | null {
  if (typeof lease !== 'object' || lease === null || Array.isArray(lease)) return null;
  const holder = (lease as Record<string, unknown>).holder;
  return typeof holder === 'string' && holder.length > 0 ? holder : null;
}

const SEAT_NAME = /^[\w.:@+-]{1,100}$/u;

export function holderIsSeatName(holder: string): boolean {
  return SEAT_NAME.test(holder);
}

/** The session a lease names beside its holder, where it names a readable one. */
export function leaseSessionOf(lease: unknown): string | null {
  if (typeof lease !== 'object' || lease === null || Array.isArray(lease)) return null;
  const session = (lease as Record<string, unknown>).session;
  return sessionIsReadable(session) ? session : null;
}

function sessionIsReadable(session: unknown): session is string {
  return typeof session === 'string' && session.length >= 1 && session.length <= LEASE_SESSION_MAX;
}

/**
 * Who a claim is counted under for `shared`: its holder, and the session where the lease names one.
 * Every pane of one box leases under one holder id, so the session is what tells two panes apart;
 * a lease naming none is counted under its holder alone, as every lease was before it could.
 */
export function leaseClaimantOf(lease: unknown): string | null {
  const holder = leaseHolderOf(lease);
  return holder === null ? null : JSON.stringify([holder, leaseSessionOf(lease)]);
}

/** Separate from {@link classifyLease}: a fanout consulting one would be mutually recursive. Base
 *  fields only — an unreadable heartbeat here would change the verdict of a lease carrying none. */
export function leaseIsUnexpired(lease: unknown, now: Date): boolean {
  const read = readLeaseFields(lease);
  return read.ok && read.stopped === null && read.expiresAt.getTime() > now.getTime();
}

export function leaseWriteTakes(prior: unknown, next: unknown, now: Date): boolean {
  if (!leaseIsUnexpired(next, now)) return false;
  return !leaseIsUnexpired(prior, now) || leaseHolderOf(prior) !== leaseHolderOf(next);
}

const NO_LEASE: LeaseReading = {
  verdict: 'none',
  holder: null,
  session: null,
  expiresAt: null,
  fanout: 0,
  stopped: false,
  silentMs: null,
  toleranceMs: null,
  detail: '',
};

const releasedInPlace = (lease: unknown): boolean => {
  const released = (lease as Record<string, unknown> | null)?.released;
  return (
    leaseHolderOf(lease) === null &&
    typeof released === 'string' &&
    !Number.isNaN(Date.parse(released))
  );
};

/** `fanout` separates `live` from `shared`; `shared` is an observation and claims no liveness. */
export function classifyLease(args: { lease: unknown; now: Date; fanout: number }): LeaseReading {
  const { lease, now, fanout } = args;
  const holder = leaseHolderOf(lease);

  if (lease === null || lease === undefined) return NO_LEASE;

  const read = readLeaseFields(lease);
  if (!read.ok && releasedInPlace(lease)) return { ...NO_LEASE, detail: 'released by a run close' };
  if (!read.ok) return malformed({ holder, fanout, detail: read.detail });

  const rest = {
    holder,
    session: read.session,
    expiresAt: read.expiresAt,
    fanout,
    silentMs: null,
    toleranceMs: null,
    detail: '',
  };
  if (read.stopped !== null) return { ...rest, verdict: 'expired', stopped: true };
  if (read.expiresAt.getTime() <= now.getTime()) {
    return { ...rest, verdict: 'expired', stopped: false };
  }

  // After the expiry tests, unlike the base fields: a holder writing a bad heartbeat must not make
  // every lapsed claim unreleasable, which is this module's own defect back under a new cause.
  const beat = readHeartbeat(lease, now);
  if (!beat.ok) return malformed({ holder, fanout, detail: beat.detail });
  const toleranceMs = beat.silentMs === null ? null : leaseSilenceToleranceMs(beat.everySeconds);
  const beating = { ...rest, silentMs: beat.silentMs, toleranceMs };
  if (beat.silentMs !== null && toleranceMs !== null && beat.silentMs > toleranceMs) {
    return { ...beating, verdict: 'abandoned', stopped: false };
  }

  if (fanout > 1) return { ...beating, verdict: 'shared', stopped: false };
  return { ...beating, verdict: 'live', stopped: false };
}

function malformed(args: { holder: string | null; fanout: number; detail: string }): LeaseReading {
  return {
    verdict: 'malformed',
    holder: args.holder,
    session: null,
    expiresAt: null,
    fanout: args.fanout,
    stopped: false,
    silentMs: null,
    toleranceMs: null,
    detail: args.detail,
  };
}

export function leaseIsWorkInProgress(verdict: LeaseVerdict): boolean {
  return verdict === 'live';
}

/** A status grace is a proxy for nobody being on the row and a breached heartbeat measures that
 *  directly, so a caller holding one need not wait the proxy out as well. */
export function leaseShowsHolderGone(verdict: LeaseVerdict): boolean {
  return verdict === 'abandoned';
}

/** `expired` and `abandoned`: releasing a `malformed` or `shared` claim hands a live run's issue to
 *  a second one. A stamped claim is not released twice, or each tick appends a `swept` entry. */
export function leaseIsReleasable(reading: LeaseReading): boolean {
  return (reading.verdict === 'expired' || reading.verdict === 'abandoned') && !reading.stopped;
}

type LeaseFields =
  | { ok: true; expiresAt: Date; stopped: string | null; session: string | null }
  | { ok: false; detail: string };

/**
 * Why a lease written into `sessionContext` is no lease, or null where it reads as one (ISS-995): the
 * write refuses it by name, rather than the next move refusing NO_HOLDER over a blob stored as sent.
 */
export function leaseShapeRefusal(lease: unknown): string | null {
  const read = readLeaseFields(lease);
  return read.ok
    ? null
    : `${read.detail}; a lease is { holder: string, renewedAt: ISO timestamp, minutes: positive number }, with optional stopped, session and heartbeat`;
}

function readLeaseFields(lease: unknown): LeaseFields {
  if (typeof lease !== 'object' || lease === null || Array.isArray(lease)) {
    return { ok: false, detail: `lease is ${Array.isArray(lease) ? 'an array' : typeof lease}` };
  }
  const obj = lease as Record<string, unknown>;

  if (leaseHolderOf(lease) === null) {
    return { ok: false, detail: 'holder is not a non-empty string' };
  }

  const renewedAt = obj.renewedAt;
  if (typeof renewedAt !== 'string' || Number.isNaN(Date.parse(renewedAt))) {
    return { ok: false, detail: 'renewedAt is not a parseable timestamp' };
  }

  const minutes = obj.minutes;
  if (typeof minutes !== 'number' || !Number.isFinite(minutes) || minutes <= 0) {
    return { ok: false, detail: 'minutes is not a positive finite number' };
  }

  const stopped = obj.stopped;
  if (stopped !== undefined && stopped !== null && typeof stopped !== 'string') {
    return { ok: false, detail: 'stopped is neither null nor a string' };
  }

  // optional, and refused by name where present and not a name: absorbed, a session that is not
  // one would count its claims under the bare holder and read a pane's work as another's
  const session = obj.session;
  if (session !== undefined && !sessionIsReadable(session)) {
    return { ok: false, detail: `session is not a string of 1 to ${LEASE_SESSION_MAX} characters` };
  }

  return {
    ok: true,
    expiresAt: new Date(Date.parse(renewedAt) + minutes * 60_000),
    stopped: typeof stopped === 'string' ? stopped : null,
    session: session ?? null,
  };
}

type HeartbeatFields =
  | { ok: true; silentMs: number | null; everySeconds: number }
  | { ok: false; detail: string };

/** Absent is no signal: a run that declared no period made no promise. A beat too far ahead is
 *  refused rather than clamped — absorbed, it reads fresh for as long as the gap lasts. */
function readHeartbeat(lease: unknown, now: Date): HeartbeatFields {
  const beat = (lease as Record<string, unknown>).heartbeat;
  if (beat === undefined || beat === null) return { ok: true, silentMs: null, everySeconds: 0 };
  if (typeof beat !== 'object' || Array.isArray(beat)) {
    return { ok: false, detail: `heartbeat is ${Array.isArray(beat) ? 'an array' : typeof beat}` };
  }
  const obj = beat as Record<string, unknown>;

  const at = obj.at;
  if (typeof at !== 'string' || Number.isNaN(Date.parse(at))) {
    return { ok: false, detail: 'heartbeat.at is not a parseable timestamp' };
  }

  const everySeconds = obj.everySeconds;
  if (typeof everySeconds !== 'number' || !Number.isFinite(everySeconds) || everySeconds <= 0) {
    return { ok: false, detail: 'heartbeat.everySeconds is not a positive finite number' };
  }

  const silentMs = now.getTime() - Date.parse(at);
  if (silentMs < -FUTURE_BEAT_TOLERANCE_MS) {
    return {
      ok: false,
      detail: `heartbeat.at is ${Math.round(-silentMs / 1000)}s ahead of this reader`,
    };
  }
  return { ok: true, silentMs: Math.max(silentMs, 0), everySeconds };
}
