// A read that did not happen is a value of its own, never a room that holds nothing (ISS-2327).

/** What the chat server answered a read it refused: no status where it never answered. */
export interface ChatReadRefusal {
  status: number | null;
  /** The server's own error code (`error-room-not-found`), where it sent one. */
  errorType?: string;
}

export type HistoryFailureKind = 'credential' | 'not-in-room' | 'unreachable' | 'refused';

export interface HistoryFailure {
  failed: true;
  kind: HistoryFailureKind;
  /** One per endpoint asked: a read tries one endpoint per room type. */
  refusals: ChatReadRefusal[];
}

export const isHistoryFailure = (read: unknown): read is HistoryFailure =>
  typeof read === 'object' && read !== null && (read as HistoryFailure).failed === true;

// an id-shaped code only: this reaches a master's brief, so none of the server's prose does
const CODE = /^error-[a-z0-9-]{1,60}$/i;

export function refusalOf(status: number | null, body?: unknown): ChatReadRefusal {
  const said = (body ?? {}) as { errorType?: unknown };
  const errorType =
    typeof said.errorType === 'string' && CODE.test(said.errorType) ? said.errorType : undefined;
  return { status, ...(errorType ? { errorType } : {}) };
}

function kindOf(r: ChatReadRefusal): HistoryFailureKind {
  if (r.status === 401) return 'credential';
  if (r.status === null || r.status >= 500) return 'unreachable';
  return r.status === 403 || r.errorType === 'error-room-not-found' ? 'not-in-room' : 'refused';
}

const RANK: readonly HistoryFailureKind[] = ['credential', 'unreachable', 'not-in-room', 'refused'];

export function historyFailureOf(refusals: ChatReadRefusal[]): HistoryFailure {
  const kinds = refusals.map(kindOf);
  return { failed: true, kind: RANK.find((k) => kinds.includes(k)) ?? 'refused', refusals };
}

export const describeHistoryFailure = (f: HistoryFailure): string =>
  f.refusals
    .map((r) =>
      r.status ? `HTTP ${r.status}${r.errorType ? ` ${r.errorType}` : ''}` : 'no answer',
    )
    .join(', ');
