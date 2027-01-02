// ISS-2418 c4: a person's word approves only the act it names, read from the message's own words.

const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Whether `text` names `term` as a word of its own, letters and digits around it not counting. */
export function namesTerm(text: string | null, term: string): boolean {
  if (!text || term.trim() === '') return false;
  return new RegExp(`(^|[^\\p{L}\\p{N}_])${escaped(term.trim())}($|[^\\p{L}\\p{N}_])`, 'iu').test(
    text,
  );
}

/** Whether `text` names the environment a ruling is for, or a word of four letters or more of its act. */
export function namesRuling(
  text: string | null,
  ruling: { act: string; environment: string },
): boolean {
  const words = ruling.act.split(/[^\p{L}\p{N}_]+/u).filter((w) => [...w].length >= 4);
  return [ruling.environment, ...words].some((term) => namesTerm(text, term));
}

export type WordReading = 'yes' | 'question' | 'not_a_yes';

const WORDS = /[\p{L}\p{N}']+/gu;
const list = (s: string) => s.split(',').map((w) => w.trim());
// a prohibition, a refusal or a stop anywhere in it, read before anything else
const FORBIDS = list(
  "don't, dont, do not, never, stop, cancel, no, nope, not yet, can't, cannot, won't, refuse, reject, " +
    'đừng, chớ, cấm, khoan, dừng, hủy, huỷ, từ chối, không được, không cho', // i18n-allow: Vietnamese words a person says yes, no or asks with
);
// what opens or closes a question said without its mark
const ASKS_FIRST = new Set(
  list(
    'is, are, am, was, were, can, could, should, would, will, shall, may, might, does, did, why, what, how, when, where, who, which, whether',
  ),
);
const ASKS_VI = list(
  'sao, gì, nào, đâu, hả, hở, nhỉ, chăng, bao giờ, bao nhiêu, mấy, có phải, liệu, à, ư', // i18n-allow: Vietnamese words a person says yes, no or asks with
);
const ENDS_ASKING = new Set(list('không, chưa, chứ, ko, k')); // i18n-allow: Vietnamese words a person says yes, no or asks with
// a wait or a negation short of a prohibition
const WAITS = list('not, wait, hold, later, không, ko, chưa, đợi, chờ, thôi, để sau, tạm'); // i18n-allow: Vietnamese words a person says yes, no or asks with
// an assent said in its own words
const ASSENTS = list(
  'ok, okay, oke, okie, yes, yep, yeah, sure, go, go ahead, do it, approve, approved, agree, agreed, ' +
    'confirm, confirmed, proceed, lgtm, đồng ý, được, ừ, vâng, duyệt, làm đi, cho phép, chốt, xác nhận, triển khai đi', // i18n-allow: Vietnamese words a person says yes, no or asks with
);
// "it is ok", "looks fine": a remark on a state, not a word on an act
const STATE_BEFORE_OK = new Set(list('is, are, was, looks, seems, still, vẫn, đang')); // i18n-allow: Vietnamese words a person says yes, no or asks with

const phrase = (words: readonly string[], p: string) => {
  const parts = p.split(' ');
  return words.some((_, i) => parts.every((w, j) => words[i + j] === w));
};

const asks = (lower: string, words: readonly string[]) => {
  const first = words[0] ?? '';
  const last = words[words.length - 1] ?? '';
  const beforeLast = words[words.length - 2] ?? '';
  return (
    lower.includes('?') ||
    ASKS_FIRST.has(first) ||
    (first === 'do' && /^(you|we|i|they)$/.test(words[1] ?? '')) ||
    ASKS_VI.some((p) => phrase(words, p)) ||
    ENDS_ASKING.has(last) ||
    (ENDS_ASKING.has(beforeLast) && /^(ạ|vậy|nhé|nhờ|hả)$/.test(last)) // i18n-allow: Vietnamese words a person says yes, no or asks with
  );
};

const assents = (words: readonly string[]) =>
  ASSENTS.some((p) => phrase(words, p)) &&
  !words.some((w, i) => /^(ok|okay|fine)$/.test(w) && STATE_BEFORE_OK.has(words[i - 1] ?? ''));

/**
 * How a person's message reads as their word on an act, failing closed (ISS-2418 c4): one that
 * forbids, refuses or stops is not a yes; a question, with or without its mark, is a question; one
 * that asks to wait, or carries no assent of its own (a complaint, a status remark), is not a yes.
 * Only an assent with none of those is a yes: a yes this misses costs one more ask, never an act
 * nobody agreed to.
 */
export function readWord(text: string | null): WordReading {
  const lower = (text ?? '').toLowerCase().normalize('NFC').replace(/[’`]/g, "'");
  const words = lower.match(WORDS) ?? [];
  if (words.length === 0 || FORBIDS.some((p) => phrase(words, p))) return 'not_a_yes';
  if (asks(lower, words)) return 'question';
  if (WAITS.some((p) => phrase(words, p))) return 'not_a_yes';
  return assents(words) ? 'yes' : 'not_a_yes';
}
