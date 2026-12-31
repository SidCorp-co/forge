// A non-member a park's words name by handle (ISS-2395 c6, c11): an all-lowercase word given a person's
// act, "the OK of thanhnh", "thanhnh scans …", "thanhnh must confirm …", "once thanhnh scans …"; no other.

const HANDLE = '([A-Za-z][A-Za-z0-9_.-]{1,30}[A-Za-z0-9])';
const IS_HANDLE = /^[a-z][a-z0-9_.-]*$/;
const ACTS =
  'scan|approve|confirm|sign|ok|okay|answer|decide|reply|supply|provide|grant|send|share|give|pay|upload|enter|accept|agree|verify|review|test|check|choose|pick|log';
const ACT_NOW = `(?:${ACTS.split('|')
  .map((v) => (v.endsWith('y') && !v.endsWith('ay') ? `${v.slice(0, -1)}ies` : `${v}s`))
  .join('|')})`;
const MODAL = String.raw`(?:must|has\s+to|needs\s+to|should|will|can)\s+(?:${ACTS})\b`;
const BY_THEIR_WORD = new RegExp(
  String.raw`\b(?:ok|okay|approval|sign-?off|go-?ahead|consent|confirmation|answer|reply|decision|word)\s+(?:of|from)\s+${HANDLE}`,
  'gi',
);
const OPENS_WITH_ACT = new RegExp(
  String.raw`(?:^|[.;:!?\n]\s*)${HANDLE}\s+(?:${ACT_NOW}\b|${MODAL})`,
  'g',
);
const ONCE_THEY_ACT = new RegExp(
  String.raw`\b(?:once|until|when|after|before)\s+${HANDLE}\s+(?:${ACT_NOW}\b|${MODAL})`,
  'gi',
);

const NOT_A_PERSON = new Set(
  'the this that these those its their his her our your my it they he she we you someone somebody anyone anybody everyone everybody nobody one each every any all both either neither who which what there here then also user users team master agent bot system server app ci cron deploy build script job run runner release staging production prod dev test tests device camera owner admin customer client nothing something node change'.split(
    ' ',
  ),
);

const handleIn = (text: string, re: RegExp): string | null => {
  for (const m of text.matchAll(re)) {
    const word = m[1] ?? '';
    if (IS_HANDLE.test(word) && !NOT_A_PERSON.has(word)) return word;
  }
  return null;
};

/** A handle-shaped word the words give a person's act, or null: the non-member a park names by handle. */
export const handleGivenAnAct = (text: string | null | undefined): string | null =>
  handleIn(text ?? '', BY_THEIR_WORD) ??
  handleIn(text ?? '', OPENS_WITH_ACT) ??
  handleIn(text ?? '', ONCE_THEY_ACT);
