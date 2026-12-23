// Babo's chat turns write as the organization's one Babo agent account (REQ-137 BC-4, BC-6).

import { agentAccountOf, mintAgentTurnCredential } from '../credentials/org-agent-account.js';
import type { TurnAuthority, TurnCredential } from '../credentials/turn-credential.js';

export const baboAccountOf = (projectId: string): Promise<string> =>
  agentAccountOf(projectId, 'babo');

export const mintBaboTurnCredential = (args: {
  authority: TurnAuthority;
  ttlMs: number;
}): Promise<TurnCredential> => mintAgentTurnCredential({ kind: 'babo', ...args });
