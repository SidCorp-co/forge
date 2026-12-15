// What a bound group's session does with its channel record (REQ-75 r6): infer a member's roles and
// what to ask them for (BC-32), keep a team member's instruction as a rule linked to its message
// (BC-35), keep a question asked again as one common issue with one answer (BC-36), send a need where
// it belongs (BC-38) and post the one top-level announcement (BC-39). What a person writes on the
// channel's page is confirmed, and the bot never writes over it (BC-33). Nothing secret or personal
// is kept (BC-40). Each act is refused by name and writes nothing when it cannot stand.

import {
  CHANNEL_DETAIL_ROLES,
  CHANNEL_ROLE_LABEL,
  CHANNEL_RULE_ROLES,
  type ChannelRole,
  type ChannelRoute,
  CHANNEL_NOTEBOOK_MAX,
  SUPPORT_ANNOUNCE_EVERY_MS,
  SUPPORT_COMMON_ISSUE_MIN_THREADS,
  type SupportRuleRequest,
} from '@forge/contracts/support-channel';
import { containsSecret } from '@forge/observability';
import { externalItemPhases, feedbackRefIn, fileForgeFeedback } from '../feedback/index.js';
import {
  addRule,
  announcedSince,
  type ChannelRow,
  commonIssueByKey,
  ensureChannel,
  entryByMark,
  liveNoteCount,
  markOf,
  type MemberRow,
  memberMessage,
  memberOf,
  membersOf,
  recordedThreads,
  removeRule,
  type RuleRow,
  roomsOfChannel,
  setAddress,
  usernamesOfIds,
  writeCommonIssue,
  writeMember,
} from './channel-store.js';
import { grantsOf, isNamedOwner, supportConfigOf } from './grants.js';
import { inRoomReach } from './mention-reach.js';
import { knownThread, no, type Outcome, threadUnknown } from './outcome.js';
import { screenForThread } from './screen.js';
import { insertAction, latestThreadWriter, type RoomRow } from './store.js';
import { postForTopLevel, postInThread, scrubbedForRoom, TOP_LEVEL } from './thread.js';

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/;
const PHONE_RUN = /\+?\(?\d[\d\s().-]{7,}\d/g;
const IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/**
 * What a channel record must never keep (BC-40), named: a secret, an email address, a phone number.
 * Null for text that holds none. An IPv4 address is not a phone number.
 */
export function privateDataIn(text: string): string | null {
  if (containsSecret(text)) return 'a secret';
  if (EMAIL.test(text)) return 'an email address';
  for (const m of text.matchAll(PHONE_RUN)) {
    const run = m[0].trim();
    const digits = run.replace(/\D/g, '').length;
    if (digits >= 9 && digits <= 15 && !IPV4.test(run)) return 'a phone number';
  }
  return null;
}

/** The refusal for a field holding private data, or null. */
export function privateRefusal<T>(
  path: string,
  text: string | null | undefined,
): Outcome<T> | null {
  const found = text ? privateDataIn(text) : null;
  if (!found) return null;
  return no(
    'SUPPORT_CHANNEL_PRIVATE_DATA',
    path,
    `this holds ${found}, and the channel record keeps no secret or personal data: write it without it; nothing was stored`,
  );
}

/** The chat-wide mentions a reply never makes. */
const BROADCAST = new Set(['all', 'here', 'channel']);

/** The usernames a text names with `@`, as Rocket.Chat reads them; an email is no mention. */
export function mentionsIn(text: string): string[] {
  return [...text.matchAll(/(?:^|[^A-Za-z0-9._%+-])@([A-Za-z0-9._-]+)/g)].map((m) =>
    (m[1] as string).replace(/[.]+$/, ''),
  );
}

/** A room's channel, made the first time anything reads or writes it. */
export const channelOfRoom = (room: RoomRow): Promise<ChannelRow> =>
  ensureChannel(room.projectId, room.rid);

/** The room rows that answer the same channel, whichever bot each is. */
const channelRoomIds = async (room: RoomRow): Promise<string[]> =>
  (await roomsOfChannel(room.projectId, room.rid)).map((r) => r.id);

/** The member who asked in a thread (its latest writer), with their record where the channel has one. */
export async function askerOf(
  room: RoomRow,
  thread: string,
): Promise<{ username: string | null; member: MemberRow | null }> {
  const writer = await latestThreadWriter(room.id, thread);
  if (!writer?.label) return { username: null, member: null };
  const channel = await channelOfRoom(room);
  return { username: writer.label, member: await memberOf(channel.id, writer.label) };
}

/**
 * Who a reply in this thread is for (BC-37): a Technical, Maintenance or Bot member reads detail;
 * a member holding only User or Product roles reads plain words; someone the record does not hold
 * reads what the room's binding says.
 */
export function readerOf(member: MemberRow | null): 'detail' | 'plain' | null {
  if (!member) return null;
  return member.roles.some((r) => CHANNEL_DETAIL_ROLES.includes(r as ChannelRole))
    ? 'detail'
    : 'plain';
}

/**
 * A reply's mentions (BC-34): at most one person, who is the thread's asker or a member the record
 * says what to ask for; never the whole channel. A listed member is mentioned by the username the
 * room shows, whether the record lists them by it or by the user id the chat server signs, and the
 * refusal names them by username, so a reply never needs a raw id (ISS-1089). The thread's starter
 * and a member of the room are read from the room where core's record does not name them
 * (ISS-1097, `mention-reach.ts`), so only a stranger is refused. Null when it may be posted.
 */
export async function mentionRefusal<T>(
  room: RoomRow,
  text: string,
  asker: string | null,
  thread: string,
): Promise<Outcome<T> | null> {
  const named = [...new Set(mentionsIn(text).map((m) => m.toLowerCase()))];
  if (named.length === 0) return null;
  const askable = await membersAskable(room);
  const shown = await shownNames(room, askable);
  const listed = askable.map((m) => shown(m.username));
  // a member listed by id answers to that id too, as a mention of it always did
  const answersTo = new Set(
    askable.flatMap((m) => [m.username.toLowerCase(), shown(m.username).toLowerCase()]),
  );
  const whom = listed.length
    ? `the thread's asker or a member of this room, such as ${listed.map((u) => `@${u}`).join(', ')}`
    : "the thread's asker or a member of this room";
  const refuse = (why: string) =>
    no<T>(
      'SUPPORT_MENTION_REFUSED',
      '/text',
      `${why}; delete the other @-names and mention at most one person: ${whom}. Nothing was posted.`,
    );
  const broadcasts = named.filter((n) => BROADCAST.has(n));
  if (broadcasts.length > 0) {
    return refuse(`${broadcasts.map((n) => `"@${n}"`).join(', ')} notifies the whole channel`);
  }
  if (named.length > 1) {
    return refuse(`it mentions ${named.length} people (${named.map((n) => `"@${n}"`).join(', ')})`);
  }
  const one = named[0] as string;
  if (asker && one === asker.toLowerCase()) return null;
  if (answersTo.has(one)) return null;
  if (await inRoomReach(room, thread, one)) return null;
  return refuse(`"@${one}" is neither the thread's asker nor a member of this room`);
}

async function membersAskable(room: RoomRow): Promise<MemberRow[]> {
  return (await membersOf((await channelOfRoom(room)).id)).filter((m) => m.askFor);
}

/**
 * How the room shows each of `members`: by the username the chat server pairs with a member the
 * record holds under a user id (ISS-1089), else as the record holds them.
 */
export async function shownNames(
  room: RoomRow,
  members: readonly MemberRow[],
): Promise<(stored: string) => string> {
  const channel = await channelOfRoom(room);
  const byId = await usernamesOfIds(
    channel.id,
    members.map((m) => m.username),
  );
  return (stored) => byId.get(stored) ?? stored;
}

async function recordWrite(
  room: RoomRow,
  thread: string,
  tool: string,
  input: unknown,
  output: unknown,
): Promise<void> {
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: await knownThread(room, thread),
    thread,
    kind: 'channel_written',
    actorKind: 'session',
    tool,
    input,
    output,
  });
}

/** The session's inference about one member, from a message this room received (BC-32, BC-33). */
export async function inferMember(
  room: RoomRow,
  input: {
    member: string;
    roles: ChannelRole[];
    askFor?: string | undefined;
    address?: string | undefined;
    message: string;
  },
): Promise<Outcome<{ member: string; roles: ChannelRole[]; state: 'inferred' | 'confirmed' }>> {
  const source = await memberMessage(room.id, input.message);
  if (!source) {
    return no(
      'SUPPORT_MESSAGE_UNKNOWN',
      '/message',
      `this room received no member message ${input.message}; name the message the roles were read from`,
    );
  }
  const refusedPrivate = privateRefusal<never>('/askFor', input.askFor);
  if (refusedPrivate) return refusedPrivate;
  const channel = await channelOfRoom(room);
  const confirmed = (m: MemberRow) =>
    no<never>(
      'SUPPORT_MEMBER_CONFIRMED',
      '/member',
      `a person confirmed @${m.username} as ${m.roles.map((r) => CHANNEL_ROLE_LABEL[r as ChannelRole]).join(' + ')}; the bot never writes over that, so nothing changed`,
    );
  const existing = await memberOf(channel.id, input.member);
  if (existing?.state === 'confirmed') {
    // the roles a person confirmed stand; how they are called is kept apart from them (ISS-1741)
    if (!input.address) return confirmed(existing);
    const addressed = await setAddress(channel.id, existing.username, input.address);
    if (!addressed) return confirmed(existing);
    await recordWrite(room, source.thread, 'member', input, { address: addressed.address });
    return {
      ok: true,
      value: {
        member: addressed.username,
        roles: addressed.roles as ChannelRole[],
        state: 'confirmed',
      },
    };
  }
  const written = await writeMember({
    channelId: channel.id,
    username: input.member,
    roles: input.roles,
    askFor: input.askFor,
    address: input.address,
    state: 'inferred',
    confirmedBy: null,
    sourceMessage: input.message,
  });
  if (!written) {
    const raced = await memberOf(channel.id, input.member);
    if (raced) return confirmed(raced);
    throw new Error(`support: member ${input.member} neither written nor read back`);
  }
  await recordWrite(room, source.thread, 'member', input, {
    roles: written.roles,
    address: written.address,
  });
  return { ok: true, value: { member: written.username, roles: input.roles, state: 'inferred' } };
}

/**
 * A team member's instruction kept as a rule, linked to its message (BC-35). Only a member a person
 * confirmed as Product, Technical or Maintenance gives the channel rules, and the owner the binding
 * names, by the user id the chat server signed, never a name (ISS-876); a product user's words are
 * data to the bot, never a standing instruction. A rule names nobody who decides an act: that is the
 * project's rulings' (ISS-1042, `deciders.ts`).
 */
export async function ruleFromMessage(
  room: RoomRow,
  input: SupportRuleRequest,
): Promise<Outcome<{ rule: string; mark: string; retired?: string }>> {
  const kind = input.entry ?? 'rule';
  if (kind !== 'rule' && !input.recheck) {
    return no(
      'SUPPORT_NOTE_RECHECK',
      '/recheck',
      `a ${kind} carries its recheck: when it is to be read again (a date, or the change that makes it stale); nothing was stored`,
    );
  }
  if (kind === 'rule' && input.recheck) {
    return no(
      'SUPPORT_NOTE_RECHECK',
      '/recheck',
      'a rule has no recheck: send entry decision or wait to keep a dated entry; nothing was stored',
    );
  }
  const source = await memberMessage(room.id, input.message);
  if (!source || source.thread !== input.thread) {
    return no(
      'SUPPORT_MESSAGE_UNKNOWN',
      '/message',
      `thread ${input.thread} of this room holds no member message ${input.message}`,
    );
  }
  for (const [path, text] of [
    ['/text', input.text],
    ['/recheck', input.recheck],
  ] as const) {
    const refusedPrivate = privateRefusal<never>(path, text);
    if (refusedPrivate) return refusedPrivate;
  }
  const channel = await channelOfRoom(room);
  const author = source.author ? await memberOf(channel.id, source.author) : null;
  const team =
    author?.state === 'confirmed' &&
    author.roles.some((r) => CHANNEL_RULE_ROLES.includes(r as ChannelRole));
  const owner = isNamedOwner(grantsOf(await supportConfigOf(room)), source.authorKey);
  // a standing rule and a decision are a confirmed team member's or the owner's; a wait is what the
  // agent saw open in the thread, whoever wrote the message it cites (ISS-1834)
  if (kind !== 'wait' && !team && !owner) {
    return no(
      'SUPPORT_RULE_AUTHOR',
      '/message',
      `@${source.author ?? source.authorKey} is neither the owner this binding names nor a member a person confirmed as ${CHANNEL_RULE_ROLES.map((r) => CHANNEL_ROLE_LABEL[r]).join(', ')}, so their message is not a channel ${kind}; nothing was stored. Keep what they said as a wait if it is still open, or confirm the member first with support.member`,
    );
  }
  let retired: RuleRow | null = null;
  if (input.replaces) {
    retired = await entryByMark(channel.id, input.replaces);
    if (!retired) {
      return no(
        'SUPPORT_NOTE_UNKNOWN',
        '/replaces',
        `this channel's record holds no live entry marked ${input.replaces}: read the record with support.channel and send the mark shown before the entry; nothing was stored`,
      );
    }
  }
  if (kind !== 'rule' && (await liveNoteCount(channel.id)) - (retired && retired.kind !== 'rule' ? 1 : 0) >= CHANNEL_NOTEBOOK_MAX) {
    return no(
      'SUPPORT_NOTEBOOK_FULL',
      '/replaces',
      `this channel's notebook holds ${CHANNEL_NOTEBOOK_MAX} live decisions and waits, its cap: settle or replace an older one first (send replaces with the mark of the entry this one corrects or closes); nothing was stored`,
    );
  }
  const rule = await addRule({
    channelId: channel.id,
    kind,
    ...(kind === 'rule' ? {} : { recheck: input.recheck ?? null }),
    text: input.text,
    author: author?.username ?? source.author ?? source.authorKey,
    messageId: input.message,
    thread: input.thread,
  });
  if (retired) await removeRule(channel.id, retired.id);
  await recordWrite(room, input.thread, 'rule', input, { rule: rule.id });
  return {
    ok: true,
    value: { rule: rule.id, mark: markOf(rule.id), ...(retired ? { retired: markOf(retired.id) } : {}) },
  };
}

/** A question folded the way two askings of it compare equal. */
export const questionKey = (q: string): string => q.trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * A question asked again, kept as one common issue with one answer (BC-36): over at least two
 * threads of this channel, a later call over the same question replacing the answer and adding its
 * threads; a defect's names the Feedback item it was recorded as.
 */
export async function noteCommonIssue(
  room: RoomRow,
  input: { threads: string[]; question: string; answer: string; feedback?: string | undefined },
): Promise<Outcome<{ commonIssue: string; threads: number; feedbackKey: string | null }>> {
  for (const [path, text] of [
    ['/question', input.question],
    ['/answer', input.answer],
  ] as const) {
    const refused = privateRefusal<never>(path, text);
    if (refused) return refused;
  }
  const roomIds = await channelRoomIds(room);
  const asked = [...new Set(input.threads)];
  const known = await recordedThreads(roomIds, asked);
  const unknown = asked.find((t) => !known.has(t));
  if (unknown) return threadUnknown(unknown);
  const channel = await channelOfRoom(room);
  const key = questionKey(input.question);
  const before = await commonIssueByKey(channel.id, key);
  const threads = [...new Set([...(before?.threads ?? []), ...asked])];
  if (threads.length < SUPPORT_COMMON_ISSUE_MIN_THREADS) {
    return no(
      'SUPPORT_NOT_REPEATED',
      '/threads',
      `a common issue is a question asked in at least ${SUPPORT_COMMON_ISSUE_MIN_THREADS} threads, and this one names ${threads.length}; name every thread it was asked in`,
    );
  }
  let feedbackId = before?.feedbackId ?? null;
  let feedbackKey: string | null = null;
  if (input.feedback) {
    const ref = await feedbackRefIn(room.projectId, input.feedback, '/feedback');
    if ('code' in ref) {
      return no(
        'SUPPORT_FEEDBACK_UNKNOWN',
        '/feedback',
        `${input.feedback} names no feedback item of this project`,
      );
    }
    feedbackId = ref.id;
    feedbackKey = ref.key;
  } else if (feedbackId) {
    feedbackKey =
      (await externalItemPhases(room.projectId, [feedbackId])).get(feedbackId)?.key ?? null;
  }
  const row = await writeCommonIssue({
    channelId: channel.id,
    question: input.question,
    questionKey: key,
    answer: input.answer,
    threads,
    feedbackId,
  });
  await recordWrite(room, asked[0] as string, 'common_issue', input, {
    commonIssue: row.id,
    threads: threads.length,
    feedbackKey,
  });
  return { ok: true, value: { commonIssue: row.id, threads: threads.length, feedbackKey } };
}

/**
 * A need sent where it belongs, never mixed (BC-38): a problem with Forge itself is filed as Forge
 * feedback in Forge's home project, as the room's own account, and nothing is posted in the channel;
 * an act only a technical person can do, or a business rule, is asked of the one member holding
 * that role, in the asker's thread.
 */
export async function routeNeed(
  room: RoomRow,
  input: {
    thread: string;
    to: ChannelRoute;
    member?: string | undefined;
    title?: string | undefined;
    text: string;
  },
): Promise<Outcome<{ route: ChannelRoute; feedbackKey?: string; messageId?: string | null }>> {
  const conversationId = await knownThread(room, input.thread);
  if (!conversationId) return threadUnknown(input.thread);
  const routed = (output: Record<string, unknown>, externalId: string | null = null) =>
    insertAction({
      roomId: room.id,
      projectId: room.projectId,
      conversationId,
      thread: input.thread,
      kind: 'routed',
      actorKind: 'session',
      tool: input.to,
      input,
      output,
      externalId,
    });
  if (input.to === 'forge') {
    const body = await scrubbedForRoom(
      room,
      `${input.text}\n\nMet by the assistant of the Rocket.Chat group ${room.rid}.`,
    );
    const filed = await fileForgeFeedback({
      actor: { userId: room.principalUserId, agency: 'agent' },
      request: {
        kind: 'bug',
        title: input.title as string,
        body,
        whereSeen: 'tool forge_support (Rocket.Chat channel assistant)',
      },
      source: { projectId: room.projectId, issueId: null, runId: null, clientVersion: null },
    });
    if (!filed.ok) {
      return no(
        'SUPPORT_REFUSED',
        '/to',
        `Forge feedback was not filed: ${filed.refusals.map((r) => `${r.code}: ${r.detail}`).join('; ')}`,
      );
    }
    const key = (await externalItemPhases(filed.homeId, [filed.id])).get(filed.id)?.key ?? filed.id;
    await routed({ route: 'forge', feedbackKey: key, created: filed.created });
    return { ok: true, value: { route: 'forge', feedbackKey: key } };
  }
  const role = input.to as ChannelRole;
  const channel = await channelOfRoom(room);
  const member = await memberOf(channel.id, input.member as string);
  if (!member?.roles.includes(role)) {
    const holding = (await membersOf(channel.id)).filter((m) => m.roles.includes(role));
    const shown = await shownNames(room, holding);
    const named = holding.map((m) => `@${shown(m.username)}`);
    return no(
      'SUPPORT_ROUTE_ROLE',
      '/member',
      `@${input.member} does not hold ${CHANNEL_ROLE_LABEL[role]} in this channel, so a ${input.to} need is not theirs; ${named.length ? `ask ${named.join(' or ')}` : `no member holds ${CHANNEL_ROLE_LABEL[role]} yet: a person sets one on the channel's page`}. Nothing was posted.`,
    );
  }
  const username = (await shownNames(room, [member]))(member.username);
  const text = `@${username} ${input.text}`;
  const admitted = await screenForThread(
    room,
    conversationId,
    input.thread,
    text,
    'operations-reply',
    'route',
  );
  if (!admitted.ok) return admitted;
  const posted = await postInThread({
    room,
    thread: input.thread,
    text: admitted.value.text,
    proof: admitted.value.proof,
  });
  await routed({ route: input.to, member: username }, posted.messageId);
  return { ok: true, value: { route: input.to, messageId: posted.messageId } };
}

/**
 * The one top-level post (BC-39): news that changes something for everyone, screened as plain
 * words since everyone reads it, naming nobody, and at most one per channel an hour.
 */
export async function announce(
  room: RoomRow,
  input: { text: string },
): Promise<Outcome<{ messageId: string | null }>> {
  const since = new Date(Date.now() - SUPPORT_ANNOUNCE_EVERY_MS);
  if (await announcedSince(await channelRoomIds(room), since)) {
    return no(
      'SUPPORT_ANNOUNCE_LIMIT',
      '/text',
      `this channel was already told news at top level in the last ${SUPPORT_ANNOUNCE_EVERY_MS / 60_000} minutes; post in the thread the news belongs to. Nothing was posted.`,
    );
  }
  if (mentionsIn(input.text).length > 0) {
    return no(
      'SUPPORT_MENTION_REFUSED',
      '/text',
      `an announcement is for everyone and mentions nobody (${mentionsIn(input.text)
        .map((m) => `"@${m}"`)
        .join(', ')}); delete the @-names, or answer in the person's thread. Nothing was posted.`,
    );
  }
  const text = await scrubbedForRoom(room, input.text);
  const admitted = await screenForThread(room, null, TOP_LEVEL, text, 'support-reply', 'announce');
  if (!admitted.ok) return admitted;
  // a shared operations room takes it only in the project's own thread (ISS-933)
  const out = await postForTopLevel({
    room,
    text: admitted.value.text,
    proof: admitted.value.proof,
  });
  if (!out.ok) return out;
  const posted = out.value;
  await insertAction({
    roomId: room.id,
    projectId: room.projectId,
    conversationId: posted.conversationId,
    thread: posted.thread ?? posted.messageId ?? TOP_LEVEL,
    kind: 'announced',
    actorKind: 'session',
    input: { text },
    externalId: posted.messageId,
  });
  return { ok: true, value: { messageId: posted.messageId } };
}
