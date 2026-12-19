// A machine's history (REQ-126 BC-15): every access to it as one list, newest first. A command and a
// scoped credential are two records in core; the page reads them as one kind of row: who, when, what,
// on which service, and how it ended. Pure: the screen only draws what this returns.

import type { ServerAccessGrantView, ServerCommandView } from "@forge/contracts/servers";
import type { LegendTone } from "@/design";

export interface HistoryRow {
  key: string;
  at: string;
  who: string;
  agency: "human" | "agent" | null;
  /** The action or credential kind, as a word the screen reads through copy. */
  what: string;
  kind: "command" | "grant";
  service: string | null;
  state: string;
  tone: LegendTone;
  result: string | null;
  /** Who decided it: approved it or rejected it, as `state` says; null for a read, a certificate or an Auto run. */
  approver: string | null;
  /** How a command came to run, only as far as the row says; null for a credential or an order whose way is not recorded. */
  mode: ServerCommandView["mode"] | "waiting" | null;
  note: string | null;
  /** What changed, key by key; empty when nothing was recorded. */
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  expiresAt: string | null;
  /** An SSH certificate's signed line (public), for the person who asked to copy. */
  certificate: string | null;
}

const COMMAND_TONES: Record<ServerCommandView["state"], LegendTone> = {
  waiting_approval: "you",
  approved: "ready",
  rejected: "err",
  running: "run",
  succeeded: "done",
  failed: "err",
};

const GRANT_TONES: Record<ServerAccessGrantView["state"], LegendTone> = {
  waiting_approval: "you",
  approved: "ready",
  rejected: "err",
  issuing: "run",
  active: "done",
  failed: "err",
  expired: "neutral",
  revoked: "neutral",
};

/** "Auto" only where the order's own mode says an auto grant ran it; "By approval" only with an approver on record. */
function commandHow(c: ServerCommandView): HistoryRow["mode"] {
  if (c.state === "waiting_approval") return "waiting";
  if (c.mode === "approved") return c.approver ? "approved" : null;
  return c.mode;
}

function commandRow(c: ServerCommandView): HistoryRow {
  return {
    key: `command:${c.id}`,
    at: c.createdAt,
    who: c.actor.name ?? "",
    agency: c.actor.agency,
    what: c.action,
    kind: "command",
    service: c.service,
    state: c.state,
    tone: COMMAND_TONES[c.state],
    result: c.result,
    approver: c.approver?.name ?? null,
    mode: commandHow(c),
    note: c.decisionNote,
    before: c.before,
    after: c.after,
    expiresAt: null,
    certificate: null,
  };
}

function grantRow(g: ServerAccessGrantView): HistoryRow {
  return {
    key: `grant:${g.id}`,
    at: g.createdAt,
    who: g.grantee.name,
    agency: null,
    what: g.kind,
    kind: "grant",
    service: null,
    state: g.state,
    tone: GRANT_TONES[g.state],
    result: g.result,
    approver: g.approver?.name ?? null,
    mode: null,
    note: g.decisionNote,
    before: null,
    after: null,
    expiresAt: g.expiresAt,
    certificate: g.certificate,
  };
}

/**
 * Every command and credential of `server`, newest first. Grants of other machines are left out by
 * name, and so is the ledger line core writes when it issues a credential: the grant row says the same
 * (who asked, who approved, how it ended), so the credential is listed once.
 */
export function historyOf(server: string, commands: ServerCommandView[], grants: ServerAccessGrantView[]): HistoryRow[] {
  const ofServer = grants.filter((g) => g.server === server);
  const issued = new Set(ofServer.map((g) => g.id));
  const lines = commands.filter((c) => c.server === server && !(c.action === "grant_access" && issued.has(String(c.params.grantId))));
  const rows = [...lines.map(commandRow), ...ofServer.map(grantRow)];
  return rows.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

export interface HistoryFigures {
  total: number;
  waiting: number;
  failed: number;
  /** Credentials a person can use right now. */
  open: number;
  /** The newest row's time, or null on a machine nothing was done on. */
  last: string | null;
}

export function figuresOf(rows: HistoryRow[]): HistoryFigures {
  return {
    total: rows.length,
    waiting: rows.filter((r) => r.state === "waiting_approval").length,
    failed: rows.filter((r) => r.state === "failed" || r.state === "rejected").length,
    open: rows.filter((r) => r.kind === "grant" && r.state === "active").length,
    last: rows[0]?.at ?? null,
  };
}

/** The newest events shown before the rest are asked for. */
export const RECENT_ROWS = 12;
