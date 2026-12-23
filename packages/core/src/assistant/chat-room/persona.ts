import type { ConversationWindowCutReason } from '../../db/schema-conversations.js';
import { MID_CONVERSATION_INSTRUCTION, rocketChatDoorPersona } from '../door-persona.js';

/**
 * The room line a cut reason earns: the instruction for a window cut before quiet, nothing for one that settled.
 */
function midConversationLine(cut: ConversationWindowCutReason | null | undefined): string | null {
  return cut === 'deadline' || cut === 'overflow' ? MID_CONVERSATION_INSTRUCTION : null;
}
export function rocketChatPersona(
  projectName: string,
  authorUsername?: string,
  opts?: {
    projectSlug?: string | undefined;
    projectId?: string | undefined;
    webBaseUrl?: string | undefined;
    botName?: string | undefined;
    /** Why the window this turn answers stopped collecting (ISS-1086). */
    cut?: ConversationWindowCutReason | null | undefined;
  },
): Promise<string> {
  return rocketChatDoorPersona(
    {
      projectName,
      venue: 'answering inside this Rocket.Chat channel',
      projectSlug: opts?.projectSlug,
      projectId: opts?.projectId,
      webBaseUrl: opts?.webBaseUrl,
    },
    { botName: opts?.botName, authorUsername, midConversation: midConversationLine(opts?.cut) },
  );
}
