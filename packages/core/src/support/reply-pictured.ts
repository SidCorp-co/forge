// A flow or a stated choice in a room post, read by its structure (guide `room-reply`), never by a flow word alone.

// biome-ignore format: the Vietnamese words stay on the one line the language directive covers
const VI = { mark: 'xong\\s+thì|sau\\s+đó|tiếp\\s+theo|tiếp\\s+đến|cuối\\s+cùng|đầu\\s+tiên|trước\\s+tiên|sau\\s+khi|bước\\s*(?:\\d+|một|hai|ba|bốn)', closing: 'ạ|nhé|nha|anh|chị|em|mà|đó|đấy|nhỉ|chứ|thì', from: 'từ', to: 'sang|đến|tới', noun: 'quy\\s+trình|các\\s+bước|luồng|trình\\s+tự', counted: '(?:hai|ba|bốn|năm|sáu|[2-9])\\s+bước|từng\\s+bước', after: 'rồi', frame: 'hoặc\\s+là|(?:mình|chúng\\s+(?:ta|em|tôi)|bên\\s+em|em|ta)\\s+(?:cũng\\s+)?có\\s+thể', or: 'hoặc', value: 'hơn|nhiều|ít|các|những|cả', choice: '(?:hai|ba|2|3)\\s+(?:cách|phương\\s+án|lựa\\s+chọn|hướng)|(?:phương\\s+án|cách)\\s+(?:1|một|a)\\b[\\s\\S]*?(?:phương\\s+án|cách)\\s+(?:2|hai|b)|một\\s+là[^\\n]*hai\\s+là' }; // i18n-allow: the Vietnamese words of a step, a closing particle, a from-to move, a flow name, a count, a choice frame, an or, a value and a choice

const WORD_START = '(?<![\\p{L}\\p{N}_])';
const WORD_END = '(?![\\p{L}\\p{N}_])';

const MARK_ANYWHERE = new RegExp(
  `${WORD_START}(?:then|step\\s*(?:\\d+|one|two|three|four)|${VI.mark}|${VI.after}(?=\\s+(?!(?:${VI.closing})${WORD_END})\\p{L}))${WORD_END}`,
  'giu',
);
const MARK_CLAUSE_START = new RegExp(
  `(?:^|[\\n,.;:!?—–]|${WORD_START}and)\\s*(?:first(?:ly)?|next|finally|lastly|afterwards|after|once)${WORD_END}(?!\\s+(?:week|month|year|day|time|release|sprint)${WORD_END})`,
  'giu',
);
const ARROW = /→|->/gu;
const MOVE = new RegExp(
  `${WORD_START}(?:goes|go|went|moves|move|moved|passes|pass|passed|sent|handed|forwarded|routed)\\s+(?:on\\s+|back\\s+)?to${WORD_END}`,
  'giu',
);
const FROM = new RegExp(`${WORD_START}(?:from|${VI.from})${WORD_END}`, 'iu');
const TO = new RegExp(`${WORD_START}(?:to|${VI.to})${WORD_END}`, 'giu');
const NAMED_FLOW = new RegExp(
  `${WORD_START}(?:(?:work)?flows?|process|steps|path|route|pipeline|${VI.noun})${WORD_END}[^:\\n]{0,40}:([^\\n]*)`,
  'iu',
);
const COUNTED_FLOW = new RegExp(
  `${WORD_START}(?:(?:(?:two|three|four|five|six|[2-9])\\s+steps)|step\\s+by\\s+step|shows?\\s+how|${VI.counted})${WORD_END}`,
  'iu',
);

const count = (re: RegExp, text: string): number => [...text.matchAll(re)].length;

function movesIn(sentence: string): number {
  const from = FROM.exec(sentence);
  return from ? count(TO, sentence.slice(from.index + from[0].length)) : 0;
}

const transitionsIn = (text: string): number =>
  count(MARK_ANYWHERE, text) +
  count(MARK_CLAUSE_START, text) +
  count(ARROW, text) +
  count(MOVE, text) +
  text.split(/[.;!?\n]+/u).reduce((n, s) => n + movesIn(s), 0);

// a flow: two or more ordered transitions, or a named flow laid out after a colon
export function flowIn(text: string): boolean {
  if (transitionsIn(text) >= 2 || COUNTED_FLOW.test(text)) return true;
  const laid = NAMED_FLOW.exec(text)?.[1] ?? '';
  return transitionsIn(laid) >= 1 || laid.split(',').filter((p) => p.trim()).length >= 3;
}

const CHOICE_FRAME = new RegExp(
  `${WORD_START}(?:either|we\\s+(?:can|could)|${VI.frame})${WORD_END}`,
  'iu',
);
const OR = new RegExp(`${WORD_START}(?:or|${VI.or})${WORD_END}`, 'giu');
const VALUE = new RegExp(
  `^(?:\\d|(?:more|less|fewer|so|the|a|an|other|others|both|all|any|several|${VI.value})${WORD_END})`,
  'iu',
);
const NAMED_CHOICE = new RegExp(
  `${WORD_START}(?:(?:two|three|2|3)\\s+(?:ways|options|plans|choices|paths|approaches)|(?:plan|option)\\s+(?:a|1|one)\\b[\\s\\S]*?\\b(?:plan|option)\\s+(?:b|2|two)|one\\s+way\\b[^\\n]*\\b(?:another|the\\s+other)\\s+way|alternatively|${VI.choice})${WORD_END}`,
  'iu',
);

const NAME = /^(?:\p{Lu}[\p{L}\p{N}]*)[,;]?$/u;

// 'or' joins two alternatives when what follows it is an action or a state of two words or more, not a number or a value
function alternativeAfter(framed: string): boolean {
  return [...framed.matchAll(OR)].some((or) => {
    const before = framed.slice(0, or.index).trim().split(/\s+/u).at(-1) ?? '';
    const rest = framed.slice(or.index + or[0].length).trim();
    const words = rest.split(/[\s,;:]+/u).filter(Boolean);
    const names = NAME.test(before) && NAME.test(words[0] ?? '');
    return !/\d/u.test(before) && !VALUE.test(rest) && !names && words.length >= 2;
  });
}

export function choiceIn(text: string): boolean {
  if (NAMED_CHOICE.test(text)) return true;
  return text.split(/[.?!\n]+/u).some((sentence) => {
    const frame = CHOICE_FRAME.exec(sentence);
    return frame ? alternativeAfter(sentence.slice(frame.index + frame[0].length)) : false;
  });
}
