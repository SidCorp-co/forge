// The Issues table's Waiting-on cell (REQ-147 criterion 7): a short plain label, the long reason on hover.
// A wait's `who` is the label; its `act` rides along only while it is itself short, and the whole
// sentence (act and rule) is the hover, never the cell.

/** The most words and characters an act may have to stay in the cell. */
const ACT_WORDS = 3;
const ACT_CHARS = 24;

export interface WaitingLabel {
  who: string;
  /** The act when short enough to sit beside `who`; null when only the hover carries it. */
  act: string | null;
  /** Everything the wait says, for the hover. */
  full: string;
}

export function waitingLabel(w: { who: string; act: string; rule?: string | null }): WaitingLabel {
  const act = w.act.trim();
  const short = act !== "" && act.length <= ACT_CHARS && act.split(/\s+/).length <= ACT_WORDS && !act.includes(",");
  const head = act ? `${w.who} · ${act}` : w.who;
  return { who: w.who, act: short ? act : null, full: w.rule ? `${head} — ${w.rule}` : head };
}
