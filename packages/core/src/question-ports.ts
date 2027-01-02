// The questions module's ports, filled once at boot: who a product question is delivered to, the
// steward decision and channel gate an answer carries out, the door it came through, and the
// requirement it names or holds, so the questions module imports no context above it.

import { recordModelCallUsage } from './agent-sessions/index.js';
import { holdersAskedOfOwner } from './capabilities/index.js';
import { markedConversationTurn } from './conversations/index.js';
import { decideChannelGate, doorOf, tokenIdOf } from './ecosystem/index.js';
import { resumeAnswered } from './pipeline/index.js';
import { provideQuestionPorts } from './questions/index.js';
import {
  contractAboutRefusal,
  requirementDatedHoldOf,
  requirementIdIn,
} from './requirements/index.js';
import { carryStewardDecision } from './steward/index.js';
import { citedRoomDecision, deliverToDecider } from './support/index.js';

export function provideQuestionSidePorts(): void {
  provideQuestionPorts({
    deliverToDecider,
    carryStewardDecision,
    decideChannelGate,
    resumeAnswered,
    doorOfRequest: (c) => doorOf(tokenIdOf(c)),
    doorOfToken: doorOf,
    conversationTurnOf: markedConversationTurn,
    requirementIdIn,
    requirementDatedHoldOf,
    contractAboutRefusal,
    citedDecision: citedRoomDecision,
    recordModelCallUsage,
    holdersAskedOfOwner,
  });
}
