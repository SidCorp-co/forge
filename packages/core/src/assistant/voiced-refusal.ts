// ISS-2111 c16: a chat room hears a refusal in its agent's words, admitted by the reply check, or nothing.

import { type ScreenedMessage, screened } from '../conversations/index.js';
import { callFastModel } from '../integrations/llm/index.js';
import { logger } from '../lib/logger.js';
import type { DoorId } from '../messaging/contract.js';
import { screenReplyAtDoor } from '../messaging/reply-screen.js';

const DOOR: DoorId = 'chat-sync';

export const RUNNER_OUTDATED = 'RUNNER_OUTDATED';

const FACTS: Record<string, readonly string[]> = {
  SPEAKER_UNLINKED: [
    'this chat account is not linked to a Forge account, so you cannot act for this person',
    'the usual fix: sign in to Forge with the same email this chat account uses and confirm the link',
    'where the chat account has no email, a project admin can link it for them',
  ],
  TURN_NO_ROLE: ['their Forge account holds no role in this project, so you cannot act for them'],
  TURN_DEVICE_NO_ROLE: [
    'their Forge account holds no role in this project, so you cannot act for them',
  ],
  TURN_TOKEN_NOT_LIVE: ['the access token they reached Forge with is revoked or expired'],
  [RUNNER_OUTDATED]: [
    'the machines free to take this run a forge-runner too old to act as this person, so it was not started',
    "the machine's owner updates forge-runner, then the person asks again",
  ],
};
const FALLBACK_FACTS = ['Forge will not let you act for this person in this project'];

export function refusalFacts(code: string | null): readonly string[] {
  return FACTS[code ?? 'SPEAKER_UNLINKED'] ?? FALLBACK_FACTS;
}

function promptOf(facts: readonly string[], said: string): string {
  return [
    "You are the team's assistant in a chat room. A person wrote to you, and you cannot answer them as asked.",
    'Facts:',
    ...facts.map((f) => `- ${f}`),
    '',
    'Their message:',
    said.slice(0, 1500),
    '',
    'Reply to them in one or two short sentences, in the language their message is written in, in your own words: say you cannot act for them yet and what they can do.',
    'Name no id, code, path, link or tool. Promise nothing. Output only the reply.',
  ].join('\n');
}

export async function voicedRefusal(args: {
  projectId: string;
  code: string | null;
  said: string;
}): Promise<ScreenedMessage | null> {
  const raw = await callFastModel(
    { surface: 'conversation', projectId: args.projectId, what: "a refused speaker's message" },
    promptOf(refusalFacts(args.code), args.said),
    300,
  );
  const text = raw?.trim() ?? '';
  if (!text) return null;
  const verdict = await screenReplyAtDoor(DOOR, {
    projectId: args.projectId,
    segments: [text],
    toolCalls: [],
    progress: null,
  });
  const admitted = screened(text, DOOR, verdict);
  if (!admitted) {
    logger.warn(
      { projectId: args.projectId, code: args.code },
      "conversations: the agent's refusal line did not pass the reply check; nothing is posted",
    );
  }
  return admitted;
}
