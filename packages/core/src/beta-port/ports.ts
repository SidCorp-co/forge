// What the beta port reaches in the design context, which the work context may not import (ISS-982):
// filing a ported beta issue as a Feedback item through the feedback module's own creation path, and
// reading what that item's triage made of it. The composition root provides both at boot.

import type {
  CreateFeedbackRequest,
  FeedbackRoute,
  FeedbackStatus,
} from '@forge/contracts/feedback';
import type { ActorAgency } from '@forge/contracts/permissions';
import { portSlot } from '../lib/port-slot.js';
import type { Refusal } from '../lib/refusal.js';

/** What a ported item's triage made of it, read from the item's own record. */
export interface PortedTriage {
  key: string;
  status: FeedbackStatus;
  route: FeedbackRoute | null;
  answer: string | null;
  /** The item a duplicate route folds this one into (ISS-1520); null on any other route. */
  duplicateOfId: string | null;
  /** The issues an issue route names, oldest first. */
  issueIds: string[];
}

interface BetaPortPorts {
  /** `feedback/index.ts:createFeedback`: the item filed, or the one already filed under `dedupKey`. */
  createFeedback: (input: {
    projectId: string;
    actor: { userId: string; agency: ActorAgency };
    request: CreateFeedbackRequest;
    dedupKey?: string | undefined;
  }) => Promise<
    | { ok: true; feedback: { id: string; key: string }; created?: boolean }
    | { ok: false; refusals: Refusal[] }
  >;
  /** `feedback/index.ts:triageOutcomesOf`. */
  triageOutcomesOf: (feedbackIds: readonly string[]) => Promise<Map<string, PortedTriage>>;
  /** `feedback/index.ts:feedbackIdOfSeq`. */
  feedbackIdOfSeq: (projectId: string, seq: number) => Promise<string | null>;
  /** `feedback/index.ts:attachToFiled`: files attached to a Feedback item as its twin's account. */
  attachToFiled: (input: {
    projectId: string;
    itemId: string;
    uploadedBy: string;
    files: readonly { name: string; mime: string; contentBase64: string }[];
  }) => Promise<{
    attached: { id: string; name: string }[];
    refused: { file: number; refusal: Refusal }[];
  }>;
  /** `feedback/messages.ts:sendMessage` as an internal note: a note for project members, no event. */
  noteOnFeedback: (input: {
    projectId: string;
    ref: string;
    actor: { userId: string; agency: ActorAgency };
    text: string;
  }) => Promise<{ ok: true } | { ok: false; refusals: Refusal[] }>;
  feedbackBodyOf: (projectId: string, itemId: string) => Promise<string | null>;
}

const slot = portSlot<BetaPortPorts>('beta-port', 'provideBetaPortPorts');
export const provideBetaPortPorts = slot.provide;
const { port } = slot;

export const createFeedback = port('createFeedback');
export const triageOutcomesOf = port('triageOutcomesOf');
export const feedbackIdOfSeq = port('feedbackIdOfSeq');
export const attachToFiled = port('attachToFiled');
export const noteOnFeedback = port('noteOnFeedback');
export const feedbackBodyOf = port('feedbackBodyOf');
