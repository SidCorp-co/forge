// The hard shape of an operations-room reply and what the audit names where one breaks it (ISS-1955,
// owner 2026-12-18 on Babo's replies: "long, not concise"): at most 3 lines, and a recommended choice
// that can be undone is taken and reported, never put to the owner as a menu. Read from the reply
// already posted and recorded as findings beside the agent's own reading, never a refusal: the brief
// and the guide teach the shape (`ops-prompt.ts`, `room-conduct.ts:SHOW_HOW`).

/** The most lines an operations reply runs unless the person asked for detail. */
export const OPERATIONS_REPLY_MAX_LINES = 3;

/** A bound on the characters too, so one wrapped paragraph is not three lines in disguise. */
export const OPERATIONS_REPLY_MAX_CHARS = 480;

/** Why a reply runs past the hard shape, or null where it keeps it. */
export function longReplyIn(text: string): string | null {
  const lines = text.split('\n').filter((l) => l.trim().length > 0).length;
  if (lines > OPERATIONS_REPLY_MAX_LINES) {
    return `it runs ${lines} lines, the bar is ${OPERATIONS_REPLY_MAX_LINES}: the outcome or the ask first, no background the reader holds, more only where the person asked for detail`;
  }
  const chars = text.trim().length;
  if (chars > OPERATIONS_REPLY_MAX_CHARS) {
    return `it runs ${chars} characters, the bar is ${OPERATIONS_REPLY_MAX_CHARS}: the outcome or the ask first, no background the reader holds, more only where the person asked for detail`;
  }
  return null;
}

/** An option marker: "(1)", "1)", "(a)", "a)" at a word start. */
const OPTION_MARK = /(?<![\p{L}\p{N}_])\(?([1-4]|[a-d])\)(?=\s)/giu;

/** A word of a recommendation: the agent names the option it would take. */
export const RECOMMENDS =
  /(?<![\p{L}\p{N}_])(?:đề\s+xuất|khuyên|nên\s+chọn|em\s+chọn|recommend\w*|i(?:'d|\s+would)\s+(?:go|pick|choose)|my\s+pick)(?![\p{L}\p{N}_])/iu; // i18n-allow: the Vietnamese words of a recommendation

/** A word of an act that cannot be undone, or that spends something: a menu is the owner's there. */
const IRREVERSIBLE =
  /(?<![\p{L}\p{N}_])(?:irreversible|cannot\s+be\s+undone|can't\s+be\s+undone|permanent\w*|production|real\s+money|không\s+(?:thể\s+)?(?:hoàn\s+tác|khôi\s+phục|quay\s+lại)|vĩnh\s+viễn|xóa|tiền\s+thật|thanh\s+toán)(?![\p{L}\p{N}_])/iu; // i18n-allow: the Vietnamese words of an act that cannot be undone

/**
 * The options of a menu put to the owner where one is recommended and nothing in it cannot be undone,
 * or null: an option list is for an irreversible act or one with no recommendation. A reply that lists
 * no options, or lists them with no pick named, is not read as one.
 */
export function reversibleMenuIn(text: string): string | null {
  const marks = [
    ...new Set([...text.matchAll(OPTION_MARK)].map((m) => (m[1] as string).toLowerCase())),
  ];
  if (marks.length < 2) return null;
  if (!RECOMMENDS.test(text) || IRREVERSIBLE.test(text)) return null;
  return `options ${marks.join('/')} with a recommended one`;
}
