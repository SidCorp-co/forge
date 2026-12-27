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
  /** What the command's service serves, else the machine's environment marked as such; null for a credential. */
  environment: { service: ServerCommandView["serviceEnvironment"]; machine: string } | null;
  state: string;
  tone: LegendTone;
  result: string | null;
  /** Who decided it: approved it or rejected it, as `state` says; null for a read, a certificate or an Auto run. */
  approver: string | null;
  /** How a command came to run, only as far as the row says; null for a credential or an order whose way is not recorded. */
  mode: ServerCommandView["mode"] | "waiting" | null;
  note: string | null;
  /** The token grant a broker call ran under, by kind and grantee; null for every other row, or a grant not in the list. */
  tokenGrant: { kind: string; who: string; apps: string[]; at: string } | null;
  /** The command an order carried, as the words it ran (set_command, exec); null for any other row. */
  ordered: string | null;
  /** A write that finished with nothing recorded before or after: the page says so instead of staying silent. */
  unrecorded: boolean;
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

const BROKER_ACTIONS: readonly string[] = ["broker_deploy", "broker_logs"];

/** A broker call names the app-token grant it ran under in its params; the list of grants says whose and what. */
function tokenGrantOf(c: ServerCommandView, grants: ServerAccessGrantView[]): HistoryRow["tokenGrant"] {
  if (!BROKER_ACTIONS.includes(c.action)) return null;
  const id = c.params.grantId;
  const g = typeof id === "string" ? grants.find((x) => x.id === id) : undefined;
  if (!g) return null;
  const apps = Array.isArray(g.scope.apps) ? g.scope.apps.filter((a): a is string => typeof a === "string") : [];
  return { kind: g.kind, who: g.grantee.name, apps, at: g.createdAt };
}

const ARGV_ACTIONS: readonly string[] = ["set_command", "exec"];
/** Writes whose before and after the agent records on every run. */
const CHANGING_ACTIONS: readonly string[] = ["set_env", "set_command", "deploy", "broker_deploy", "restart", "scale"];

/** The argv an order carried, read from its own params (already screened where the row is served), never from what the machine reported. */
function orderedOf(c: ServerCommandView): string | null {
  if (c.action === "deploy") {
    const parts = [c.params.script, c.params.version, c.params.target, c.params.image].filter((v): v is string => typeof v === "string" && v.length > 0);
    return parts.length > 0 ? parts.join(" ") : null;
  }
  if (!ARGV_ACTIONS.includes(c.action)) return null;
  const argv = c.params.command;
  return Array.isArray(argv) && argv.every((w) => typeof w === "string") && argv.length > 0 ? argv.join(" ") : null;
}

function commandRow(c: ServerCommandView, grants: ServerAccessGrantView[]): HistoryRow {
  return {
    key: `command:${c.id}`,
    at: c.createdAt,
    who: c.actor.name ?? "",
    agency: c.actor.agency,
    what: c.action,
    kind: "command",
    service: c.service,
    environment: { service: c.serviceEnvironment, machine: c.environment },
    state: c.state,
    tone: COMMAND_TONES[c.state],
    result: c.result,
    approver: c.approver?.name ?? null,
    mode: commandHow(c),
    note: c.decisionNote,
    tokenGrant: tokenGrantOf(c, grants),
    ordered: orderedOf(c),
    unrecorded: CHANGING_ACTIONS.includes(c.action) && (c.state === "succeeded" || c.state === "failed") && c.before === null && c.after === null,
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
    environment: null,
    state: g.state,
    tone: GRANT_TONES[g.state],
    result: g.result,
    approver: g.approver?.name ?? null,
    mode: null,
    note: g.decisionNote,
    tokenGrant: null,
    ordered: null,
    unrecorded: false,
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
  const rows = [...lines.map((c) => commandRow(c, grants)), ...ofServer.map(grantRow)];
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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ChangeLine {
  /** The key as written; the screen reads it through copy, else as words. */
  key: string;
  /** What it held, as text a person reads: a name for a user id, "None" for an empty list. */
  value: string;
}

/**
 * What a row changed, as lines a person reads: a user id is a member's name (or `unknown`), a list is
 * its items, an empty list `none`, a nested object its own keys. A raw id or a JSON line is never text.
 */
export function changeLines(o: Record<string, unknown>, names: ReadonlyMap<string, string>, none: string, unknown: string, prefix = ""): ChangeLine[] {
  const word = (v: unknown): string => {
    if (typeof v === "string") return UUID.test(v) ? (names.get(v) ?? unknown) : v;
    return typeof v === "number" || typeof v === "boolean" ? String(v) : "";
  };
  return Object.entries(o).flatMap(([k, v]): ChangeLine[] => {
    const key = prefix ? `${prefix}.${k}` : k;
    if (Array.isArray(v)) return [{ key, value: v.length === 0 ? none : v.map(word).filter(Boolean).join(", ") || none }];
    if (v && typeof v === "object") return changeLines(v as Record<string, unknown>, names, none, unknown, key);
    return [{ key, value: v === null || v === undefined || v === "" ? none : word(v) }];
  });
}
