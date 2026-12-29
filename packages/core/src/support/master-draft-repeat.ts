// An earlier ask of the master's that nobody it named has answered yet, and a draft that asks it again (FB-1737):
// the ask sat on line 3 of an earlier post, past the first-words cut, and the same person was asked twice.

import { asksIn } from './reply-shape.js';

export interface PostedLine {
  tool: string | null;
  projectId: string;
  forProject: string | null;
  at: Date;
  text: string | null;
  kind?: string | null;
  actorKind?: string | null;
  label?: string | null;
}

export interface OpenAsk {
  at: Date;
  text: string;
  askLines: string[];
  asked: string[];
}

export const REPEATED_ASK = 'ROOM_REPLY_REPEATED_ASK';
const WHOLE_UP_TO = 600;
const SHARED_WORDS = 2;
const MENTION = /(?:^|[\s(])@([\w.-]{2,})/gu;
const WORD = /[\p{L}\p{N}]{4,}/gu;
const COMMON = new Set(
  'please could would should with this that these those have from your what when which there here them they will into about just also still need want know then than'.split(
    ' ',
  ),
);

const mentionsIn = (text: string): string[] => [
  ...new Set([...text.matchAll(MENTION)].map((m) => String(m[1]).toLowerCase())),
];

const wordsOf = (text: string): Set<string> =>
  new Set(
    (text.toLowerCase().normalize('NFC').match(WORD) ?? []).filter((w) => !COMMON.has(w)),
  );

const askLinesOf = (text: string): string[] =>
  text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && asksIn(l));

/** Own posts that ask and have no later word from a person they named, or from anyone when they named nobody. */
export function openAsksOf(projectId: string, lines: readonly PostedLine[]): OpenAsk[] {
  const said = lines.filter((l) => l.kind === 'message_in' && l.actorKind === 'member');
  return lines
    .filter(
      (l) =>
        l.tool === 'master_post' &&
        (l.forProject ?? l.projectId) === projectId &&
        l.text &&
        asksIn(l.text),
    )
    .map((l) => {
      const text = l.text as string;
      return { at: l.at, text, askLines: askLinesOf(text), asked: mentionsIn(text) };
    })
    .filter(({ at, asked }) => {
      const later = said.filter((s) => s.at > at);
      return asked.length === 0
        ? later.length === 0
        : !later.some((s) => asked.includes(s.label?.trim().toLowerCase() ?? ''));
    });
}

/** The post whole when it is short enough to read, else the lines that ask. */
export const openAskShown = (a: OpenAsk): string =>
  a.text.length <= WHOLE_UP_TO || a.askLines.length === 0
    ? a.text.replace(/\s*\n\s*/gu, ' / ')
    : a.askLines.join(' / ');

/** A named flag, never a refusal: the draft asks a person it already asked about the same thing, unanswered. */
export function repeatedAskFlag(draft: string, open: readonly OpenAsk[]): string | null {
  if (!asksIn(draft)) return null;
  const asked = mentionsIn(draft);
  const words = wordsOf(draft);
  const hit = open.find((a) => {
    const samePerson =
      asked.length === 0 ? a.asked.length === 0 : asked.some((n) => a.asked.includes(n));
    const theirs = wordsOf(a.askLines.length > 0 ? a.askLines.join(' ') : a.text);
    const shared = [...words].filter((w) => theirs.has(w)).length;
    return samePerson && shared >= SHARED_WORDS;
  });
  if (!hit) return null;
  const who = hit.asked.length > 0 ? hit.asked.map((n) => `@${n}`).join(', ') : 'the room';
  return `${REPEATED_ASK}: you asked ${who} the same at ${hit.at.toISOString()} and no answer came: wait, or follow up on that post instead of asking again; nothing is refused`;
}
