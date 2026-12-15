// What a room's session keeps in its channel record's rules and notebook (REQ-75 r6 BC-35, ISS-1834): a
// team member's instruction as a rule, what the room's decider decided as a decision, and what is
// open as a wait, each linked to its message, a decision or a wait carrying its recheck and retired by
// a later entry's mark. Each act is refused by name and writes nothing when it cannot stand.

import {
  CHANNEL_NOTEBOOK_MAX,
  CHANNEL_ROLE_LABEL,
  CHANNEL_RULE_ROLES,
  type ChannelRole,
  type SupportRuleRequest,
} from '@forge/contracts/support-channel';
import { channelOfRoom, privateRefusal, recordWrite } from './channel.js';
import {
  addRule,
  entryByMark,
  liveNoteCount,
  markOf,
  removeRule,
} from './channel-notebook-store.js';
import { memberMessage, memberOf, type RuleRow } from './channel-store.js';
import { grantsOf, isNamedOwner, supportConfigOf } from './grants.js';
import { no, type Outcome } from './outcome.js';
import type { RoomRow } from './store.js';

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
  if (
    kind !== 'rule' &&
    (await liveNoteCount(channel.id)) - (retired && retired.kind !== 'rule' ? 1 : 0) >=
      CHANNEL_NOTEBOOK_MAX
  ) {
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
    value: {
      rule: rule.id,
      mark: markOf(rule.id),
      ...(retired ? { retired: markOf(retired.id) } : {}),
    },
  };
}
