// A machine's recorded sessions (REQ-126 BC-15): one line each, newest first. Pure: the screen draws what
// this returns, and a session's entries are read only where its line is opened.

import type { ServerSessionState, ServerSessionView } from "@forge/contracts/servers";
import type { LegendTone } from "@/design";

const TONES: Record<ServerSessionState, LegendTone> = { open: "run", closed: "done", cut: "err" };

export interface SessionRow {
  id: string;
  level: "shell" | "root";
  who: string;
  at: string;
  state: ServerSessionState;
  tone: LegendTone;
  entries: number;
}

export const sessionRowOf = (s: ServerSessionView): SessionRow => ({ id: s.id, level: s.level, who: s.actor.name, at: s.startedAt, state: s.state, tone: TONES[s.state], entries: s.entryCount });

/** The sessions of `server`, newest first; another machine's are left out by name. */
export const sessionRowsOf = (server: string, sessions: ServerSessionView[]): SessionRow[] =>
  sessions
    .filter((s) => s.server === server)
    .map(sessionRowOf)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));

/** The newest sessions shown before the rest are asked for. */
export const RECENT_SESSIONS = 5;
