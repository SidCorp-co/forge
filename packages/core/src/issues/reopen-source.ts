// Who sent an issue back to `reopen`, written as the lead of the move's reason and read back from it
// (ISS-2144): a reconcile's bulk reopen is told from a verdict's by the standing row alone.

export type ReopenSource =
  | { kind: 'verdict'; id: string }
  | { kind: 'reconcile'; id: string }
  | { kind: 'release_check'; id: string | null };

export function reopenSourceLead(s: ReopenSource): string {
  const kind = s.kind === 'release_check' ? 'release check' : s.kind;
  return s.id ? `Reopened by ${kind} ${s.id}` : `Reopened by ${kind}`;
}

const REOPEN_LEAD = /^Reopened by (verdict|reconcile|release check)(?: (\S+?))?:/;

/** Who sent an issue back, read from the lead `reopenSourceLead` wrote on its reopen move; null for any other reopen. */
export function reopenSourceOf(reason: string | null): string | null {
  const m = reason ? REOPEN_LEAD.exec(reason) : null;
  if (!m) return null;
  const id = m[2] ? (/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(m[2]) ? m[2].slice(0, 8) : m[2]) : null;
  return id ? `${m[1]} ${id}` : (m[1] ?? null);
}
