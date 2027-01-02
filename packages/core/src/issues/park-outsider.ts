const HANDLE = '@?([A-Za-z][A-Za-z0-9_.-]{1,30}[A-Za-z0-9])';
const IS_HANDLE = /^[a-z][a-z0-9_.-]*$/;
const IS_NAME = /^[A-Z][a-z0-9_.-]*$/;
const NAME_ENDS = /^\s*(?:$|[.,;:!?)]|(?:on|for|at|to|and|or|before|after|by|in|first|now)\b)/i;
const ACTS =
  'scan|approve|confirm|sign|ok|okay|answer|decide|reply|supply|provide|grant|send|share|give|pay|upload|enter|accept|agree|verify|review|test|check|choose|pick|log';
const ACT_NOW = `(?:${ACTS.split('|')
  .map((v) => (v.endsWith('y') && !v.endsWith('ay') ? `${v.slice(0, -1)}ies` : `${v}s`))
  .join('|')})`;
const MODAL = String.raw`(?:must|has\s+to|needs\s+to|should|will|can)\s+(?:${ACTS})\b`;
const THEIR_WORD =
  'ok|okay|approval|sign-?off|go-?ahead|consent|confirmation|answer|reply|decision|word';
const BY_THEIR_WORD = new RegExp(
  String.raw`\b(?:${THEIR_WORD}|scan|check|review|test)\s+(?:of|from|by)\s+${HANDLE}`,
  'gi',
);
const WAITING_ON = new RegExp(String.raw`\b(?:waiting|waits?)\s+(?:on|for)\s+${HANDLE}`, 'gi');
const POSSESSIVE = new RegExp(String.raw`${HANDLE}['’]s\s+(?:${THEIR_WORD})\b`, 'gi');
const TO_ACT = new RegExp(String.raw`${HANDLE}\s+to\s+(?:${ACTS})\b`, 'g');
const OPENS_WITH_ACT = new RegExp(
  String.raw`(?:^|[.;:!?\n]\s*|@)${HANDLE}\s+(?:${ACT_NOW}\b|${MODAL})`,
  'g',
);
const ONCE_THEY_ACT = new RegExp(
  String.raw`\b(?:once|until|when|after|before)\s+${HANDLE}\s+(?:${ACT_NOW}\b|${MODAL})`,
  'gi',
);

const NOT_A_PERSON = new Set(
  'whether how why where when if approval review feedback access merge input data key keys token credentials answer reply decision confirmation payment the this that these those its their his her our your my it they he she we you someone somebody anyone anybody everyone everybody nobody one each every any all both either neither who which what there here then also user users team master agent bot system server app ci cron deploy build script job run runner release staging production prod dev test tests device camera owner admin customer client nothing something node change'.split(
    ' ',
  ),
);

const handleIn = (text: string, re: RegExp, nameLast = false): string | null => {
  for (const m of text.matchAll(re)) {
    const word = m[1] ?? '';
    if (NOT_A_PERSON.has(word.toLowerCase())) continue;
    const after = text.slice((m.index ?? 0) + m[0].length);
    const name = IS_NAME.test(word) && (!nameLast || NAME_ENDS.test(after));
    if (IS_HANDLE.test(word) || name) return word;
  }
  return null;
};

/** The non-member a park names (ISS-2395 c6, c11; ISS-2432 c4, c6): a handle, name or @mention given an act, or null. */
export const handleGivenAnAct = (text: string | null | undefined): string | null => {
  const t = text ?? '';
  return (
    handleIn(t, BY_THEIR_WORD, true) ??
    handleIn(t, WAITING_ON, true) ??
    handleIn(t, POSSESSIVE) ??
    handleIn(t, OPENS_WITH_ACT) ??
    handleIn(t, ONCE_THEY_ACT) ??
    handleIn(t, TO_ACT)
  );
};
