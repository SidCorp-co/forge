// One user-room reply as the reply metrics count it (`reply-metrics.ts`); split out for that file's line cap.

/** One real reply as the rows hold it: its room, who it answered, when, and counts. Never its words. */
export interface ReplyRow {
  room: string;
  thread?: string;
  /** The person it answered (the latest member message before it in its thread), or its thread where none is known. */
  asker: string;
  /** The message it answered: a burst is replies to ONE message (ISS-1534); the asker where none is known. */
  question?: string;
  at: Date;
  length: number;
  images: number;
  /** The reply said what a screen shows. */
  screen: boolean;
  /** The reply walks through a flow: three numbered steps or more (`isFlowAnswer`). */
  flow: boolean;
  hedge: boolean;
  ledger: boolean;
  /** A post inside the thread's posting budget of the agent's previous post, with no message of the person between (ISS-1535). */
  overBudget: boolean;
  /** The reply words a correction of an earlier post: it is a new post where it could have edited that one (ISS-1535). */
  correction: boolean;
  /** The decisions the reply asks of a person: its question marks (`decisionsIn`). */
  decisions: number;
  /** The recommendation marks it carries (`RECOMMENDATION_PATTERN`): a decision needs one each. */
  recommendations: number;
  /** The reply tells the person the matter was handed up or on (`ESCALATION_PATTERN`). */
  escalation: boolean;
  /** The reply names a box path, a file link or a localhost link (`UNREACHABLE_PLACE_PATTERN`): a place nobody in a room can open (ISS-1567). */
  place: boolean;
  waiting?: boolean;
  internal?: boolean;
  investigations?: number | null;
}
