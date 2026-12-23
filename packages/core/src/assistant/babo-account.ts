// Babo's chat turns write as the organization's one Babo agent account (REQ-137 BC-4, BC-6).

import type { TurnAuthority, TurnCredential } from '../credentials/turn-credential.js';
import { agentAccountOf, mintAgentTurnCredential } from './org-agent-account.js';

export const baboAccountOf = (projectId: string): Promise<string> =>
  agentAccountOf(projectId, 'babo');

export const mintBaboTurnCredential = (args: {
  authority: TurnAuthority;
  ttlMs: number;
}): Promise<TurnCredential> => mintAgentTurnCredential({ kind: 'babo', ...args });
