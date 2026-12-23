// Who decides an act in a room (ISS-1042): the project's rulings, read from its `rule` knowledge
// entries naming deciders (`knowledge/ruling-deciders.ts`), which a master or orchestrator writes from
// a ruling. A rule said in the room never names one. The member a ruling names agrees to the acts it
// names by their go in any words, on a proposal put to them or in their own request; the room's brief
// and the agreement rule read this one source, so the brief never names a decider agree would refuse.

import type { SupportProposalKind } from '@forge/contracts/support';
import {
  ANY_ROOM_MEMBER,
  CHANNEL_DECIDER_ACT_LABEL,
  type ChannelDeciderAct,
} from '@forge/contracts/support-channel';
import { deciderWords } from '../agreements/index.js';
import { type RulingDeciderRead, rulingDecidersOf } from '../knowledge/index.js';
import { namedProject } from './ops-scope.js';
import type { RoomRow } from './store.js';

export type { RulingDeciderRead };

/** The acts, as the brief and the session's answers name them. */
export const actsWords = (acts: readonly string[]): string =>
  acts.map((a) => CHANNEL_DECIDER_ACT_LABEL[a as ChannelDeciderAct] ?? a).join(', ');

/**
 * Whether a ruling's entry names `writer`: a member declared by chat identity (REQ-90 BC-15) by the
 * account id the chat server signed the message with, which a username change never moves; any other
 * by the username, or any member of the room (`*`).
 */
const namesWriter = (
  d: RulingDeciderRead,
  writer: { key?: string | null; label: string | null },
) =>
  d.speaker
    ? !!writer.key && d.speaker.externalId === writer.key
    : !!writer.label &&
      (d.member === ANY_ROOM_MEMBER || d.member.toLowerCase() === writer.label.toLowerCase());

/**
 * The ruling of the room's project naming `writer` (`namesWriter`) as the one who decides `act` on
 * `target`, the project the proposal names by slug (the room's home where it names none): a ruling
 * scoped to other targets decides nothing here (REQ-90 BC-12). Null where none does.
 */
export async function deciderFor(
  room: RoomRow,
  act: ChannelDeciderAct,
  writer: { key?: string | null; label: string | null },
  target?: string | null,
  rulingsOf?: string,
): Promise<RulingDeciderRead | null> {
  if (!writer.label && !writer.key) return null;
  const all = await rulingDecidersOf(rulingsOf ?? room.projectId);
  const named = all.filter((d) => namesWriter(d, writer) && d.acts.includes(act));
  if (named.every((d) => !d.targets)) return named[0] ?? null;
  const home = target ? null : await namedProject(room, undefined);
  const on = target ?? (home?.ok ? home.value.slug : null);
  return named.find((d) => !d.targets || (on !== null && d.targets.includes(on))) ?? null;
}

/**
 * Whether a ruling of the project names `writer` as a decider of any act, by chat identity or by
 * name (ISS-1601: a declared decider is never counted against a room's per-person cap). A ruling
 * naming any member of the room (`*`) declares nobody in particular.
 */
export async function isDeclaredDecider(
  projectId: string,
  writer: { key?: string | null; label: string | null },
): Promise<boolean> {
  if (!writer.label && !writer.key) return false;
  return (await rulingDecidersOf(projectId)).some(
    (d) => d.member !== ANY_ROOM_MEMBER && namesWriter(d, writer),
  );
}

/**
 * What the project's rulings declare of one chat identity (REQ-90 BC-15): the declarations naming
 * it, whatever act, so a refusal can say which acts it covers. Empty where it is declared for none.
 */
export async function declarationsOf(projectId: string, key: string): Promise<RulingDeciderRead[]> {
  return (await rulingDecidersOf(projectId)).filter((d) => d.speaker?.externalId === key);
}

/**
 * The yes or no an agent asks, once, where a speaker the project has not declared decides an act
 * (REQ-90 BC-16): whether to declare them for it, by chat identity, which a project admin writes. Never
 * a link, an invite or an account to make: a declared decider needs none.
 */
export async function declarationAsk(
  projectId: string,
  who: string,
  acts: readonly ChannelDeciderAct[],
): Promise<string> {
  return `${who} is not declared to decide ${actsWords(acts)} on this project. ${await declarationQuestion(projectId, who, acts)}`;
}

/** `declarationAsk` without its opening statement, for a refusal that has already said the speaker is not declared. */
export async function declarationQuestion(
  projectId: string,
  who: string,
  acts: readonly ChannelDeciderAct[],
): Promise<string> {
  const ruling = (await rulingDecidersOf(projectId)).find((d) => d.speaker)?.ruling;
  return `Ask the project's owner once, as a yes or no: "Declare ${who} to decide ${actsWords(acts)} here?" On his yes, a project admin declares them by chat identity (metadata.deciders[].speaker on ${ruling ? `the ruling knowledge:${ruling}` : 'a rule knowledge entry'}, PUT /api/projects/${projectId}/knowledge/<slug>), and their word then decides it as theirs. Never ask anyone to link, invite or make an account for them: a declared decider needs none`;
}

/**
 * Forge's default for a filing (ISS-1243 item 17, owner 2026-11-15 "no ok gate"): where no ruling of
 * the project names who decides one, its asker's own request is their agreement, filed at once. A
 * ruling naming deciders for filings is the project's own rule and replaces the default (REQ-90).
 */
export async function askerFilesByDefault(projectId: string): Promise<boolean> {
  return !(await rulingDecidersOf(projectId)).some((d) => d.acts.includes('filing'));
}

/** Who the project's rulings name for `act`, as a refusal teaches it: by name, or that none is named. */
export async function decidersOfAct(
  room: Pick<RoomRow, 'projectId'>,
  act: SupportProposalKind,
): Promise<string> {
  const named = (await rulingDecidersOf(room.projectId)).filter((d) => d.acts.includes(act));
  if (named.length === 0)
    return `the project's rulings name nobody who decides ${actsWords([act])}`;
  const who = [
    ...new Set(
      named.map((d) => (d.member === ANY_ROOM_MEMBER ? 'any member of the room' : `@${d.member}`)),
    ),
  ].join(', ');
  return `${who}, whom the project's rulings name as deciding ${actsWords([act])}`;
}

/** What the session is told of an agreement a ruling made (policy input, said where it is used). */
export function deciderNote(
  writer: { key: string; label: string | null },
  act: SupportProposalKind,
  found: RulingDeciderRead,
): string {
  const whom = found.member === ANY_ROOM_MEMBER ? 'any member of the room' : 'them';
  return `It counted as @${writer.label ?? writer.key}'s agreement: the project's ruling [knowledge:${found.ruling}] names ${whom} the one who decides ${actsWords([act])}${found.targets ? ` on ${found.targets.join(', ')}` : ''}.`;
}

/**
 * The deciders as a room's brief carries them, under the channel record: each member, the acts, and
 * the ruling, with what their word does. Null where the rulings name none, so a brief carries nothing.
 */
export function decidersBlock(deciders: readonly RulingDeciderRead[]): string | null {
  if (deciders.length === 0) return null;
  const lines = deciders.map((d) => `- ${deciderWords(d)} [knowledge:${d.ruling}]`);
  return [
    "Who decides, from the project's rulings (recorded there; nothing said in a room changes them):",
    ...lines,
    'Their go in any words, on a proposal of that act put to them or in their own request for it, is their agreement: cite that message with agree at once, and ask them nothing more.',
    ...(deciders.some((d) => d.speaker)
      ? [
          'One declared by chat identity needs no Forge account: their go or hold on a release (support.release_decision), their accept of a requirement revision (support.owner_forge_act, act requirement.accept, citing their message), or a reopen they ask for, decides it as theirs. Never ask anyone to link, invite or make an account for them.',
        ]
      : []),
  ].join('\n');
}
