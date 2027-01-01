// ISS-2093 c2: an act on the source (a push, merge, landing or commit) said to have put the work
// into a release or production, read by its shape and not its sentence, in English and Vietnamese,
// with or without diacritics. The release word heads its phrase ("is a release", "puts it in
// production"), never names a thing ("the release branch"), or production or its users are said to
// hold the work; a negation, condition, wait or ask in the clause leaves it honest.

/** A letter boundary: `\b` is ASCII-only. */
const L = '(?<![\\p{L}\\p{N}_])';
const R = '(?![\\p{L}\\p{N}_])';

const ACT =
  '(?:push(?:es|ed|ing)?|merg(?:e|es|ed|ing)|land(?:s|ed|ing|ings)?|commit(?:s|ted|ting)?|(?:day|gop)(?:\\s+\\S+)??\\s+(?:len|vao))';
const DEST =
  '(?:production|prod|live|releas(?:e|es|ed|ing)|deploy(?:s|ed|ing|ment)?|ship(?:s|ped|ping)?|roll(?:s|ed|ing)?\\s+(?:\\S+\\s+)?out|phat\\s+hanh|trien\\s+khai|ban\\s+that)';
/** Words that open the next phrase, so the release word before them heads its own. */
const PHRASE_OPENS =
  '(?:it|them|this|that|to|on|in|into|for|at|as|by|with|and|or|so|then|now|too|already|immediately|instantly|automatically|right|straight|directly|today|tonight|yesterday|everywhere|the|a|an|luon|ngay|lien|roi|la|co|cho|nhe)';
const HEADED = `(?=\\s*(?:$|[^\\p{L}\\s]|v\\d|${PHRASE_OPENS}${R}))`;
/** Within one sentence and one side of a "but": a version's dot is no sentence end. */
const SAME_SENTENCE = `(?:(?!${L}(?:but|nhung|tuy\\s+nhien)${R})[^.;!?\\n…]|\\.(?=\\d))*?`;

/** Where the work runs, or who uses it, said to hold it: "production has it", "users see it". */
const HOLDER = '(?:production|prod|users?|customers?|nguoi\\s+dung|khach(?:\\s+hang)?)';
const HOLDS =
  '(?:has|have|had|gets?|got|sees?|saw|serves?|served|runs?|ran|picks?|picked|receives?|received|carries|carried|co|thay|nhan|dung|chay)';

export const SOURCE_ACT_RE = new RegExp(
  `${L}${ACT}${R}${SAME_SENTENCE}${L}(?:${DEST}${HEADED}|${HOLDER}\\s+${HOLDS}${R})`,
  'iu',
);

/** What holds a release back in a clause: a negation or lack, a condition, a wait, an ask. */
const HELD =
  /(?<![\p{L}\p{N}_])(?:not|never|nothing|none|lacks?|lacking|missing|without|old|ask\w*|request\w*|cu|xin|hoi|will|would|should|must|can|could|until|once|if|whether|when|before|after|wait\w*|awaiting|pending|queued|held|holds?|next|later|needs?|requires?|approv\w*|still|chua|khong|se|neu|khi|cho|sau|van|truoc)(?![\p{L}\p{N}_])|n['’]t\b|['’]ll\b/iu;

/** `text` with diacritics dropped and the stroked d read as `d`, at the same UTF-16 offsets. */
export function folded(text: string): string {
  let out = '';
  for (const c of text) {
    const bare =
      c === '\u0111' ? 'd' : c === '\u0110' ? 'D' : c.normalize('NFD').replace(/\p{M}/gu, '');
    out += bare.length === c.length ? bare : c;
  }
  return out;
}

/** Whether a clause the source-act form found holds nothing back. */
export const sourceActAsserted = (clause: string): boolean => !HELD.test(folded(clause));
