import type { AnswerResume } from '@forge/contracts/questions';
// What a question needs from the contexts below work: the steward decision an answer carries out, the channel gate it may decide, the door a
// person answered through, the conversation turn that asked it, and the requirement or contract it
// is about. The composition root provides them at boot.

import type { PersonVia } from '@forge/contracts/ecosystem';
import type { ProjectHolder } from '@forge/contracts/project-holders';
import type { StewardDecision, StewardDecisionSubject } from '@forge/contracts/steward';
import type { Context } from 'hono';
import type { Tx } from '../db/client.js';
import type { ConversationAdapter } from '../db/schema-conversations.js';
import { portSlot } from '../lib/port-slot.js';
import type { AuthVars } from '../middleware/auth.js';

/** The conversation turn a session ran for, as its own record names it. */
interface ConversationTurnMeta {
  venue: { adapter: ConversationAdapter; externalId: string };
  conversationId: string;
  windowId: string;
  askedByLabel: string | null;
}

/** An answer to a steward decision question (REQ-48 BC-5), which the steward carries out as the answerer. */
export interface StewardDecisionAnswer {
  questionId: string;
  projectId: string;
  /** The item it decides: the issue or requirement it stands on, or the feedback item it is about. */
  subject: { kind: StewardDecisionSubject; id: string };
  decision: StewardDecision;
  /** The option chosen: a link's names the requirement and BC (`stewardLinkOf`). */
  optionId: string;
  by: string;
  /** The answerer's reason, which a keep and a drop take. */
  note: string | null;
  /** The fingerprint its options carry: the run that asked and the basis it read. */
  fingerprint: string | null;
  /** When the question was asked: what it decides is the item as it stood then. */
  askedAt: Date;
}

/** A decision recorded in a room, as an answer cites it (`support/room-decisions.ts:citedRoomDecision`). */
export interface CitedDecisionRow {
  id: string;
  key: string;
  value: string;
  by: string;
  message: string | null;
}

export type CitedDecision =
  | { ok: true; decision: CitedDecisionRow }
  | {
      ok: false;
      why: 'unknown' | 'elsewhere' | 'superseded' | 'not_person' | 'not_about';
      decision?: CitedDecisionRow | undefined;
      settles?: string | undefined;
    };

/**
 * Where a product question reached the decider, or why it reached none (REQ-136 BC-9): a room they
 * read, else a direct message; where neither does, the cause and who can restore a route, and
 * nothing is claimed delivered.
 */
export type DeciderDelivery =
  | { reached: true; via: 'room' | 'dm'; where: string; venue: 'named' | 'default' }
  | { reached: false; cause: string; restoredBy: string };

interface QuestionPorts {
  /** Put a product question to the project's named decider in a room or direct message they read. */
  deliverToDecider: (args: {
    projectId: string;
    questionId: string;
    deciderId: string;
  }) => Promise<DeciderDelivery>;
  /**
   * Carry a steward decision out as the answerer, recording the answer (`answerIn`) in the act's own
   * transaction, so the answer and the act it names commit together or not at all.
   */
  carryStewardDecision: <R>(
    answer: StewardDecisionAnswer,
    answerIn: (tx: Tx) => Promise<R>,
  ) => Promise<R>;
  decideChannelGate: (
    tx: Tx,
    args: {
      documentId: string;
      projectId: string;
      optionId: string;
      note: string | undefined;
      by: string;
      via: PersonVia;
    },
  ) => Promise<void>;
  resumeAnswered: (p: {
    issueId: string;
    questionId: string;
    body: string;
    answeredBy: string;
  }) => Promise<AnswerResume | null>;
  /** The door the request came through: the CLI's token, or the web. */
  doorOfRequest: (c: Context<{ Variables: AuthVars }>) => Promise<PersonVia>;
  /** The door a token came through: the CLI's, or the assistant's for a turn's. */
  doorOfToken: (tokenId: string) => Promise<PersonVia>;
  /** Null when the session ran no conversation turn; `{ meta: null }` when its record of one is unreadable. */
  conversationTurnOf: (metadata: unknown) => { meta: ConversationTurnMeta | null } | null;
  /** The requirement `ref` (REQ-n or uuid) names in the project, or null when it names none. */
  requirementIdIn: (tx: Tx, projectId: string, ref: string) => Promise<string | null>;
  requirementDatedHoldOf: (id: string, now: Date) => Promise<{ why: string; until: Date } | null>;
  /** Why `contract` is not one the project publishes or consumes; null when it is. */
  contractAboutRefusal: (projectId: string, contract: string) => Promise<string | null>;
  /**
   * The recorded decision an answer cites (ISS-1985), read for the item the question stands on: found,
   * or why it cannot be cited. A room's decision lives in the conversations context.
   */
  citedDecision: (
    projectId: string,
    decisionId: string,
    on: {
      questionId: string;
      issueId: string | null;
      feedbackIds: readonly string[];
      requirementIds?: readonly string[];
      askedOf?: string | null;
    },
  ) => Promise<CitedDecision>;
  /** Records a model call core made itself, counted in the project's cost (a suggested answer's draft). */
  recordModelCallUsage: (args: {
    projectId: string;
    model: string;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    requestCount: number;
    recordedAt: Date;
  }) => Promise<void>;
  /** The recorded holders an ask of the owner names instead, with what to say; null when none has it. */
  holdersAskedOfOwner: (
    holders: readonly ProjectHolder[],
    text: string,
    questionId: string,
  ) => { holders: ProjectHolder[]; say: string } | null;
}

const slot = portSlot<QuestionPorts>('questions', 'provideQuestionPorts');
export const provideQuestionPorts = slot.provide;
const { port } = slot;

export const carryStewardDecision = <R>(
  answer: StewardDecisionAnswer,
  answerIn: (tx: Tx) => Promise<R>,
): Promise<R> => slot.get().carryStewardDecision(answer, answerIn);
export const deliverToDecider = port('deliverToDecider');
export const decideChannelGate = port('decideChannelGate');
export const resumeAnswered = port('resumeAnswered');
export const doorOfRequest = port('doorOfRequest');
export const doorOfToken = port('doorOfToken');
export const conversationTurnOf = port('conversationTurnOf');
export const requirementIdIn = port('requirementIdIn');
export const requirementDatedHoldOf = port('requirementDatedHoldOf');
export const contractAboutRefusal = port('contractAboutRefusal');
export const citedDecision = port('citedDecision');
export const recordModelCallUsage = port('recordModelCallUsage');
export const holdersAskedOfOwner = port('holdersAskedOfOwner');
