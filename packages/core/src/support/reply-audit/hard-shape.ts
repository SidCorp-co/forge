// The hard shape of an operations-room reply and what the audit names where one breaks it (ISS-1955, ISS-2045).

import { OPERATIONS_REPLY_MAX_LINES } from '../../guides/index.js';

export { OPERATIONS_REPLY_MAX_LINES };

export const OPERATIONS_REPLY_MAX_CHARS = 480;

export const BLOCK_OPTION_LINE = /^\s*(?:[-*•]|\(?(?:[1-9]|[a-d])[.)])\s+\S/iu;

export const REPLY_SHAPE_LINE =
  /(?<![\p{L}\p{N}_])(?:reply|answer|trả\s+lời|gõ|nhắn)(?![\p{L}\p{N}_]).*?(?<![\p{L}\p{N}_])[1-9][a-d]?(?![\p{L}\p{N}_])/iu; // i18n-allow: the Vietnamese words of how to answer

/** A numbered line ending on its question mark: one of several questions in a block, never an option. */
const NUMBERED_QUESTION = /^\s*\(?[1-9][.)]\s.*\?\s*$/u;

export function isAskBlock(text: string): boolean {
  const lines = text.split('\n').filter((l) => l.trim().length > 0);
  const options = lines.filter((l) => BLOCK_OPTION_LINE.test(l) && !NUMBERED_QUESTION.test(l));
  const said = lines.filter((l) => !BLOCK_OPTION_LINE.test(l) && !REPLY_SHAPE_LINE.test(l));
  const first = lines[0];
  return (
    options.length >= 2 &&
    said.length <= 2 &&
    first !== undefined &&
    (!BLOCK_OPTION_LINE.test(first) || NUMBERED_QUESTION.test(first)) &&
    RECOMMENDS.test(text)
  );
}

export function longReplyIn(text: string): string | null {
  const lines = text.split('\n').filter((l) => l.trim().length > 0).length;
  if (lines > OPERATIONS_REPLY_MAX_LINES && !isAskBlock(text)) {
    return `it runs ${lines} lines, the bar is ${OPERATIONS_REPLY_MAX_LINES}: the outcome or the ask first, no background the reader holds, more only where the person asked for detail`;
  }
  const chars = text.trim().length;
  if (chars > OPERATIONS_REPLY_MAX_CHARS) {
    return `it runs ${chars} characters, the bar is ${OPERATIONS_REPLY_MAX_CHARS}: the outcome or the ask first, no background the reader holds, more only where the person asked for detail`;
  }
  return null;
}

const OPTION_MARK = /(?<![\p{L}\p{N}_])\(?([1-4]|[a-d])\)(?=\s)/giu;

export const RECOMMENDS =
  /(?<![\p{L}\p{N}_])(?:đề\s+xuất|khuyên|nên\s+chọn|em\s+chọn|recommend\w*|i(?:'d|\s+would)\s+(?:go|pick|choose)|my\s+pick)(?![\p{L}\p{N}_])/iu; // i18n-allow: the Vietnamese words of a recommendation

const IRREVERSIBLE =
  /(?<![\p{L}\p{N}_])(?:irreversible|cannot\s+be\s+undone|can't\s+be\s+undone|permanent\w*|production|real\s+money|không\s+(?:thể\s+)?(?:hoàn\s+tác|khôi\s+phục|quay\s+lại)|vĩnh\s+viễn|xóa|tiền\s+thật|thanh\s+toán)(?![\p{L}\p{N}_])/iu; // i18n-allow: the Vietnamese words of an act that cannot be undone

export function reversibleMenuIn(text: string): string | null {
  const marks = [
    ...new Set([...text.matchAll(OPTION_MARK)].map((m) => (m[1] as string).toLowerCase())),
  ];
  if (marks.length < 2) return null;
  if (!RECOMMENDS.test(text) || IRREVERSIBLE.test(text)) return null;
  return `options ${marks.join('/')} with a recommended one`;
}
