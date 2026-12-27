// The groups the stand-in chat server (`support-chat-server.ts`) is asked to make (ISS-2327):
// `groups.create`, `groups.invite`, and the knobs a room setup is planted with.

import type { Member } from './support-chat-types.js';

/** `users.info` of one of `people`, by `userId` or by `username`. */
export function userInfo(
  url: URL,
  people: readonly Member[],
  emails: ReadonlyMap<string, string>,
): [number, unknown] {
  const id = url.searchParams.get('userId');
  const named = url.searchParams.get('username');
  const member = people.find((m) => m.userId === id || m.username === named);
  if (!member) return [400, { success: false, error: 'User not found' }];
  const email = emails.get(member.userId);
  const address = email ? { emails: [{ address: email, verified: true }] } : {};
  return [
    200,
    { success: true, user: { _id: member.userId, username: member.username, ...address } },
  ];
}

/** The stand-in's bot and its three people. */
export interface ServedAccounts {
  bot: { userId: string };
  alice: Member;
  bob: Member;
  carol: Member;
}

const listed = (server: ServedAccounts) => [
  { _id: server.bot.userId, username: 'supportbot' },
  ...[server.alice, server.bob, server.carol].map((m) => ({ _id: m.userId, username: m.username })),
];

export interface MadeGroup {
  name: string;
  members: { _id: string; username: string }[];
}

export class StandInGroups {
  readonly made = new Map<string, MadeGroup>();
  /** Runs after `groups.create` made a group and before it answers. */
  onCreated: (() => Promise<void>) | null = null;
  inviteRefused: string | null = null;
  /** Whether the stream hands the bot its own posts, as Rocket.Chat does. */
  echoOwnPosts = true;
  /** What was done, in order: `post <rid>`, `delete <rid>`, `invite <rid> <username>`. */
  readonly log: string[] = [];
  private seq = 0;

  /** `groups.members`: a made group's own members, else the bot and the three people. */
  members(rid: string, server: ServedAccounts) {
    const members = this.made.get(rid)?.members ?? listed(server);
    return { success: true, members, count: members.length, offset: 0, total: members.length };
  }

  /** Logs a line posted; true where the stream is to hand the bot nothing of it. */
  posted(rid: string): boolean {
    this.log.push(`post ${rid}`);
    return !this.echoOwnPosts;
  }

  changed(path: string, rid: unknown): void {
    if (path.endsWith('chat.delete')) this.log.push(`delete ${String(rid)}`);
  }

  async serve(
    path: string,
    body: Record<string, unknown>,
    server: ServedAccounts,
  ): Promise<[number, unknown]> {
    const [bot, ...people] = listed(server);
    if (path.endsWith('groups.create') && bot) return this.create(String(body.name), bot);
    return this.invite(
      String(body.roomId),
      people.find((m) => m._id === body.userId),
    );
  }

  private async create(
    name: string,
    bot: { _id: string; username: string },
  ): Promise<[number, unknown]> {
    if ([...this.made.values()].some((g) => g.name === name)) {
      return [400, { success: false, errorType: 'error-duplicate-channel-name' }];
    }
    this.seq += 1;
    const rid = `NEW${this.seq}${Math.random().toString(36).slice(2, 8)}`;
    this.made.set(rid, { name, members: [bot] });
    await this.onCreated?.();
    return [200, { success: true, group: { _id: rid, name } }];
  }

  private invite(
    rid: string,
    who: { _id: string; username: string } | undefined,
  ): [number, unknown] {
    const group = this.made.get(rid);
    if (!group || !who) return [400, { success: false, errorType: 'error-invalid-user' }];
    if (this.inviteRefused === who.username)
      return [400, { success: false, errorType: 'error-not-allowed' }];
    group.members.push(who);
    this.log.push(`invite ${rid} ${who.username}`);
    return [200, { success: true }];
  }
}
