/**
 * A person named the way a room names them, not by a Forge account (ISS-2283 c110, FB-1647): an
 * honorific before a name ("anh Thanh"), a name owning a person's act ("Lucy's verdict"), or a name
 * right after a wait ("waits on Gray"). A capitalised day or month, or a product word with a capital
 * inside it ("TestFlight"), is no name.
 */

const NAME = '\\p{Lu}\\p{Ll}+(?![\\p{L}\\p{N}])';
const HONORIFIC =
  '(?:[Aa]nh|[Cc]h[iị]|[Ee]m|[Cc]h[uú]|[Cc][oô]|[Bb][aá]c|[Oo]ng|[Ôô]ng|[Bb][aà]|Mrs?\\.?|Ms\\.?)'; // i18n-allow: Vietnamese honorifics a room writes before a name
const ACT =
  'look|verdict|review|check|answer|decision|call|ok|OK|approval|sign-off|go-ahead|reply|confirmation|test|feedback|input|word|pick|choice';
const NOT_A_NAME =
  /^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|January|February|March|April|May|June|July|August|September|October|November|December|The|This|That|It|Its|Forge)$/;

const ROOM_NAME = [
  new RegExp(`(?<![\\p{L}])(${HONORIFIC} ${NAME})`, 'gu'),
  new RegExp(`(?<![\\p{L}])(${NAME})['’]s (?:${ACT})\\b`, 'gu'),
  new RegExp(
    `\\b(?:[Ww]ait(?:s|ing)?|[Pp]arked|[Hh]eld|[Hh]olds?) (?:on|for) (?:the |an? )?(${NAME})`,
    'gu',
  ),
  // a later waiter in a list: "waits on Jarvis, then Lucy" (FB-1923)
  new RegExp(
    `\\b[Ww]ait(?:s|ing)? (?:on|for) [^.;:,]{1,30}?(?:,\\s*(?:then |and |or )?|\\s+(?:then|and|or)\\s+)(?:the |an? )?(${NAME})`,
    'gu',
  ),
];
const NEGATED = /\b(?:no|nobody|none|not|never|nor)\b[^.;]{0,20}$/i;

/** The first person the words name as a room does, with its honorific where one stands, else null. */
export function roomNameIn(text: string, agents: readonly string[] = []): string | null {
  const agent = new Set(agents.map((a) => a.trim().toLowerCase()));
  let first: { at: number; name: string } | null = null;
  for (const re of ROOM_NAME) {
    for (const m of text.matchAll(re)) {
      const name = m[1] ?? '';
      const last = name.split(' ').at(-1) ?? '';
      if (
        NOT_A_NAME.test(last) ||
        agent.has(last.toLowerCase()) ||
        agent.has(name.toLowerCase()) ||
        NEGATED.test(text.slice(0, m.index))
      )
        continue;
      if (!first || m.index < first.at) first = { at: m.index, name };
      break;
    }
  }
  return first?.name ?? null;
}
