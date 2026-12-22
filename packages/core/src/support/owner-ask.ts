// A channel agent's question to the owner, through the project's one technical channel (REQ-77
// BC-12, ISS-1246; owner 2026-11-15: every ask of the owner goes there and nowhere else). The agent
// asks from the thread the question arose in; the ask is posted in the technical channel alone (the
// project's thread of the shared operations room, never the owner's direct message where the
// organization shares that room, and refused by name where there is none, `technicalChannelOf`)
// and recorded on the asker's thread naming where it went. The owner's reply there, by the id the
// chat server signed for its writer, is the answer: a reply to the ask's own line answers that ask,
// and any other message of his there answers the one ask waiting there. It reaches the asking session
// as its next message in the asker's thread (marked as the answer to that question), the issue the
// question named as a note carrying his own words, and, where the agent asked on a master's behalf,
// the Forge question it named (ISS-871): recorded as that question's answer, as the owner's linked
// Forge account, through the questions door (`answerAs`), whose `question.answered` wakes the master
// who asked. Nobody else's message answers it, whatever it says: who wrote it is the server's word,
// never the text's. Both halves are `routed` actions of the asker's thread, so no state lives anywhere
// the record does not.

import { no, type Outcome } from './outcome.js';
import type { RoomRow } from './store.js';

/** The tool an ask is recorded under on the asker's thread. */
export const ASK = 'ask_owner';

export interface AskInput {
  question: string;
  /** The issue key the answer is also written on. */
  record: string | null;
  issueId: string | null;
  /** The master's Forge question the answer is recorded on (ISS-871); absent on an older ask. */
  questionId?: string | null;
  /** The parked question's thread it was handed in (ISS-873), where it was asked from it. */
  handedIn?: string;
  /** The escalated case this ask puts to him, and the wait it was made for (ISS-1536): his reply is written into it. */
  caseId?: string;
  caseSeq?: number;
}

/** Where an ask went in the technical channel, as its `routed` action's output keeps it. */
export interface AskedAt {
  owner: string;
  mentioned: boolean;
  channel: 'thread' | 'dm';
  /** The room it was posted in: the shared operations room, or the direct message. */
  rid: string;
  /** The project's thread of the shared room it was posted in; null in a direct message. */
  thread: string | null;
  messageId: string | null;
}

/**
 * `ask_owner` was the retired channel agent's act (ISS-2027): a room is voiced by its project's master,
 * which asks the owner through a case (`case_say`) and the questions door. Refused by name, nothing posted.
 */
export async function askOwner(
  _room: RoomRow,
  _request: {
    thread: string;
    question: string;
    record?: string | undefined;
    forgeQuestion?: string | undefined;
    case?: string | undefined;
  },
): Promise<
  Outcome<{
    messageId: string | null;
    mentioned: boolean;
    record: string | null;
    forgeQuestion: string | null;
  }>
> {
  return no(
    'SUPPORT_OWNER_NOT_NAMED',
    '/action',
    "ask_owner was a channel agent's act, and that agent is retired: put the question to the owner's seat with support.case_say { title, body, thread, waitOn: { role: owner } } instead. Nothing was asked",
  );
}
