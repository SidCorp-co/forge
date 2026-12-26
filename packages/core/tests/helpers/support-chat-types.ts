// The shapes a support-group test reads of a chat server (split from support-chat-server.ts to stay under the file-size cap).

export interface Member {
  userId: string;
  username: string;
  authToken?: string;
}

/** One line the bot posted in the group. */
export interface BotLine {
  id: string;
  text: string;
  tmid: string | null;
  attachments: import('../../src/integrations/rocketchat/index.js').RocketChatAttachment[];
  /** The image a line posts, where it is one (`rooms.mediaConfirm`, ISS-1024). */
  file?: { name: string; mime: string; bytes: Buffer };
}

/** What a test needs of a chat server, stand-in or real. */
export interface ChatServer {
  serverUrl: string;
  rid: string;
  bot: { userId: string; authToken: string };
  alice: Member;
  bob: Member;
  /** `who` writes `text` in the group, in thread `tmid` when given; answers the message id. */
  say(who: Member, text: string, tmid?: string): Promise<string>;
  /** Every line the bot posted since the world started, oldest first. */
  botLines(): Promise<BotLine[]>;
  close(): Promise<void>;
}

/** A post written while core was down: `bot` an app's or another bot's, `tmid` the thread it answers in. */
export type AwayPost = { bot?: boolean; tmid?: string };
