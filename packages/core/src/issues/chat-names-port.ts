// The chat names a project's bound rooms know people by (ISS-2283 c138), which `call-names.ts` reads
// beside its members and org admins: the support domain owns the rooms and the issue kernel imports no
// domain, so the composition root fills this at boot (`support-ports.ts:provideSupportPorts`).

import { portSlot } from '../lib/port-slot.js';

const slot = portSlot<{
  /** The chat usernames of the project's bound rooms: people, Forge's own bot, and the other bots recorded (`support/chat-names.ts`). */
  chatNamesOfProject: (
    projectId: string,
  ) => Promise<{ people: string[]; bots: string[]; outsideAgents: string[] }>;
}>('issues chat-names', 'provideChatNamesPort');
export const provideChatNamesPort = slot.provide;
export const chatNamesOfProject = slot.port('chatNamesOfProject');
