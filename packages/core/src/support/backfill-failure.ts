// Why a room's history could not be read, said as what answered and who can put it right (ISS-2283).

import type { ChatReadRefusal } from '../integrations/rocketchat/index.js';

export interface CheckFailure {
  answered: string;
  putRight: string;
}

const CHAT_ADMIN = 'whoever runs the chat server';
const PROJECT_ADMIN = "a project admin, on the project's Rocket.Chat integration,";

/** The history read tries one endpoint per room type, so the answers are read together. */
export function refusedByChat(refusals: readonly ChatReadRefusal[]): CheckFailure {
  const saying = (r: ChatReadRefusal | undefined) =>
    r?.status ? `HTTP ${r.status}${r.errorType ? ` ${r.errorType}` : ''}` : 'no answer to the read';
  const unauthorized = refusals.find((r) => r.status === 401);
  if (unauthorized) {
    return {
      answered: `the chat server refused the bot account (${saying(unauthorized)}): it is deactivated or its token is no longer taken`,
      putRight: `${CHAT_ADMIN} re-activates the bot account, or ${PROJECT_ADMIN} gives the connection a new token`,
    };
  }
  const down = refusals.find((r) => r.status === null || r.status >= 500);
  if (down) {
    return {
      answered: `the chat server is down or unreachable (${saying(down)})`,
      putRight: `${CHAT_ADMIN} brings it back`,
    };
  }
  const gone = refusals.find((r) => r.errorType === 'error-room-not-found');
  if (gone) {
    return {
      answered: `the chat server found no such room for the bot (${saying(gone)})`,
      putRight: `${PROJECT_ADMIN} unbinds the room, or a room owner adds the bot back to it`,
    };
  }
  return {
    answered: `the chat server refused the history read (${saying(refusals.at(-1))})`,
    putRight: `${CHAT_ADMIN} reads why it refuses the bot this room`,
  };
}

export const outsideRoom: CheckFailure = {
  answered: 'the chat server holds no subscription of the bot to this room',
  putRight: "a room owner adds the bot to it, or a project admin changes the binding's rooms",
};

/** A failure before the chat server was asked, or after it answered: the connection or the binding. */
export const failedHere = (detail: string): CheckFailure => ({
  answered: detail,
  putRight: `${PROJECT_ADMIN} puts the connection or the room's binding right`,
});
