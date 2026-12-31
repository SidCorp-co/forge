import type { AgreedRecord } from './reads.js';

export interface ProgressFacts {
  shipped: number;
  closedUnshipped: number;
  inFlight: number;
  remaining: number;
  total: number;
}

/** What the tracker says about one issue a message names. */
export interface IssueRow {
  readonly seq: number;
  readonly merged: boolean;
  readonly status: string;
}

/** One result a tool returned this turn, by the name the turn called it. */
export interface ToolResultEntry {
  readonly name: string;
  readonly text: string;
  /** The call was refused or threw: what it answered grounds nothing. */
  readonly isError?: boolean | undefined;
}

/**
 * One read of the turn a figure can come from: the turn's report runs as one, or one declared read
 * (`figure-sources.ts:FIGURE_READS`), with what naming it in the reply looks like (REQ-30 BC-1).
 */
export interface FigureSource {
  /** `report` for the turn's runs; otherwise the read, by the name the Assistant's tool for it has. */
  readonly read: string;
  /** The values it returned, rounded: index `d` holds them at `d` decimals. */
  readonly values: readonly ReadonlySet<number>[];
  /** Whether a passage of the reply names this read. */
  readonly namedIn: (passage: string) => boolean;
}

/**
 * What `figures-rule.ts` holds a figure to, and `figure-sources.ts` asks it to name: the turn's
 * report runs, the results of the reads declared as grounding, and what the person asked.
 */
export interface FigureFacts {
  /** Every value the person's question holds; a figure equal to one is theirs, said back. */
  readonly asked: ReadonlySet<number>;
  /** How many of the turn's report runs were found and read. */
  readonly runs: number;
  /** The values the runs' frames hold, rounded: index `d` holds them at `d` decimals. */
  readonly held: readonly ReadonlySet<number>[];
  /** Every read the turn made that a figure can come from, the runs among them where there are any. */
  readonly sources: readonly FigureSource[];
}

export interface MessageFacts {
  /** The project's active issue prefix, for naming a citation back to its author. */
  readonly prefix: string | null;
  /** Every prefix the project holds, so a citation under a retired one is still read. */
  readonly prefixes: readonly string[];
  readonly knownIssueIds: ReadonlySet<string>;
  readonly knownIssueSeqs: ReadonlySet<number>;
  /** Keyed by issue sequence, for the rules that read what the tracker holds. */
  readonly issueRows: ReadonlyMap<number, IssueRow>;
  readonly toolCalls: readonly {
    name: string;
    arguments: string;
    /** The call was refused or threw; a refused read grounds nothing. */
    isError?: boolean | undefined;
  }[];
  /** The tools the writer's turn was offered, by the names it calls them; empty where none is known. */
  readonly offeredTools: readonly string[];
  readonly progress: ProgressFacts | null;
  /**
   * The counts the writer's own reads returned this turn, as JSON numbers: a figure among them was
   * read, not made up, though no project-wide snapshot holds it (a release's 26 landed issues).
   */
  readonly readCounts: ReadonlySet<number>;
  readonly noticeFigures: ReadonlySet<number>;
  /**
   * The dates (`YYYY-MM-DD`) the memories this turn's reads returned speak as of: a decision the
   * reply takes from memory is cited with one of them (MJ-5, `status-claims-rule.ts`).
   */
  readonly memoryDates: ReadonlySet<string>;
  /** The read of the issues the message names threw: a rule needing those rows holds it, naming itself (`claim-rules.ts:ISSUES_UNREAD`). */
  readonly issueLookupFailed: boolean;
  /**
   * Every value the person's question holds, where the caller gave it: a figure equal to one is
   * theirs, said back, and no rule reads it as the reply's own claim.
   */
  readonly asked: ReadonlySet<number>;
  /** What the person said, as they typed it; null where the screen was given none. */
  readonly question: string | null;
  /** Null only where the screen was given no question (a synthesis turn); any door's turn is judged. */
  readonly figures: FigureFacts | null;
  /**
   * The blocks held with this reply, as JSON, where the caller holds them: they are what would be
   * shown with it, so a block's text is read from them. Null reads it from the turn's calls.
   */
  readonly heldBlocks: readonly string[] | null;
  /**
   * The records this conversation wrote through the person's agreement (REQ-30 BC-4): a chat's write
   * lands only when they press Record it, so a reply's claim to a record is held to these. Empty
   * where the reply belongs to no conversation.
   */
  readonly agreedRecords: readonly AgreedRecord[];
}

export const NO_FACTS: MessageFacts = {
  prefix: null,
  prefixes: [],
  knownIssueIds: new Set(),
  knownIssueSeqs: new Set(),
  issueRows: new Map(),
  toolCalls: [],
  offeredTools: [],
  progress: null,
  readCounts: new Set(),
  noticeFigures: new Set(),
  memoryDates: new Set(),
  issueLookupFailed: false,
  asked: new Set(),
  question: null,
  figures: null,
  heldBlocks: null,
  agreedRecords: [],
};

export function facts(over: Partial<MessageFacts>): MessageFacts {
  return { ...NO_FACTS, ...over };
}
