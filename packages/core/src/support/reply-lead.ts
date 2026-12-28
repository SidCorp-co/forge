// What the first line of a room post states (guide `room-reply`): it passes only on an outcome, never on a word list of openers.

// biome-ignore format: the Vietnamese words stay on the one line the language directive covers
const VI = { address: 'anh|chị|em|bạn|ạ|mọi người|cả nhà|nhé|nha', greet: 'xin|chào|dạ|vâng|cảm|ơn|ơi|kính|gửi', courtesy: 'xin\\s+chào|chào|kính\\s+gửi|cảm\\s+ơn|cám\\s+ơn|xin\\s+lỗi|chúc|xin\\s+phép', outcome: 'xong|lên|sửa|chạy|lỗi|hỏng|hoàn\\s+thành|phát\\s+hành|khắc\\s+phục|ổn|bình\\s+thường|trở\\s+lại', state: 'đã|xong|được|rồi|giờ|là|có\\s+thể|đang|vẫn|chưa|không|sẽ|nằm|hết', yes: 'có|không|chưa|đúng|rồi', count: 'hai|ba|bốn|năm|sáu|bảy|tám|chín|mười', item: 'điểm|việc|ý|tin|vấn\\s+đề|chuyện|thông\\s+tin', speak: '(?:em|mình|tôi|chúng\\s+(?:em|tôi)|bên\\s+em)\\s+(?:xin\\s+(?:phép\\s+)?)?(?:(?:muốn|sẽ|đã|vừa)\\s+)?(?:báo|gửi|cập\\s+nhật|thông\\s+báo|chia\\s+sẻ|có\\s+tin|nhắn|nói|tóm\\s+tắt|kiểm\\s+tra|xem|rà|đọc|tìm\\s+hiểu)', ahead: 'như\\s+sau|sau\\s+đây|dưới\\s+đây|bên\\s+dưới', tail: 'ạ|nhé|nha|anh|chị', step: 'đầu\\s+tiên|trước\\s+tiên|sau\\s+đó|bước\\s*\\d' }; // i18n-allow: the Vietnamese words of an address, a greeting, a courtesy, a state, an answer, a count, a message item, a speaker's own act, a pointer ahead and a step

const WORD_END = '(?![\\p{L}\\p{N}_])';
const WORD_START = '(?<![\\p{L}\\p{N}_])';

const GREETING_WORDS = new Set(
  `hi|hello|hey|thanks|thank|you|dear|good|morning|afternoon|evening|all|team|there|everyone|guys|folks|ok|okay|${VI.greet}|${VI.address}`.split(
    /[|\s]+/u,
  ),
);
const POLITE_PREFIX = `(?:(?:${[...GREETING_WORDS].join('|')})\\s+)*`;
const COURTESY_LEAD = new RegExp(
  `^${POLITE_PREFIX}(?:hi|hello|hey|dear|good\\s+(?:morning|afternoon|evening|day|night)|(?:many\\s+)?thanks|thank\\s+you|sorry|apologies|hope|happy|have\\s+a|${VI.courtesy})${WORD_END}`,
  'iu',
);
const OUTCOME_WORD = new RegExp(
  `${WORD_START}(?:fixed|done|live|deployed|merged|shipped|released|ready|resolved|works|working|failed|broken|finished|landed|sent|saved|synced|restored|blocked|down|green|red|${VI.outcome})${WORD_END}`,
  'iu',
);

const PREPOSITION = '(?:on|of|in|for|about|with|to|from|at|by|over|into|re)';
const NOT_PREP = `(?!${PREPOSITION}${WORD_END})`;
const VERB_BARE = `${NOT_PREP}\\p{L}+(?=\\s+\\S)`;
const VERB_S = `${NOT_PREP}\\p{L}+(?<![su])s(?=\\s+\\S)`;
const COUNTED = `(?:\\d+(?:[.,:]\\d+)?\\s*(?:%|(?!(?:things|points|items|updates|notes|topics|questions|matters|bits|${VI.item})${WORD_END})\\p{L})|(?:two|three|four|five|six|seven|eight|nine|ten|${VI.count})\\s+(?!(?:things|points|items|updates|notes|topics|questions|matters|bits|${VI.item})${WORD_END})\\p{L})`;
const STATE = new RegExp(
  [
    `${WORD_START}(?:is|are|was|were|be|been|has|have|had|will|can|could|does|did|should|would|may|might|must|cannot|now|still|already|again|no\\s+longer|nothing|none)${WORD_END}`,
    `${WORD_START}(?:\\p{L}+n['’]t|\\p{L}+['’](?:re|ve|ll)|(?:it|that|there|everything|nothing)['’]s)${WORD_END}`,
    `${WORD_START}(?:\\p{L}{3,}ed|done|gone|broken|written|shown|taken|given|seen|sent|built|made|found|lost|paid|kept|stuck|went|came|ran|got|took|began|fell|rose|broke|became|gave|held|stood)${WORD_END}`,
    `${WORD_START}(?:(?:the|a|an|this|that|your|our|its|their|my|every|each|no)\\s+${NOT_PREP}\\p{L}+(?:\\s+${NOT_PREP}\\p{L}+)?|it|this|that|everything|nothing|one)\\s+${VERB_S}`,
    `^\\p{L}+(?<![su])s\\s+${VERB_BARE}`,
    `${WORD_START}${COUNTED}`,
    `${WORD_START}(?:${VI.state})${WORD_END}`,
    `^(?:yes|yeah|yep|no|nope|${VI.yes})(?:\\s+(?:${VI.tail}))*$`,
  ].join('|'),
  'iu',
);
const TOPIC = new RegExp(
  `${WORD_START}(?:is|are|['’]s)\\s+(?:about|regarding|concerning)${WORD_END}`,
  'iu',
);

const SPEAKER_ACT = new RegExp(
  `^${POLITE_PREFIX}(?:(?:so|well|right|and|but)\\s+)*(?:${[
    "here(?:['’]s|\\s+is|\\s+are|\\s+comes)",
    "let(?:['’]s|\\s+(?:me|us))",
    '(?:just\\s+)?(?:wanted|writing|sharing|sending|passing\\s+on|reaching\\s+out|checking\\s+in|following\\s+up|circling\\s+back|looping\\s+in)',
    "(?:i|we)(?:['’](?:d|ll|m|ve|re)|\\s+(?:would|will|am|are|have|had|just|also|quickly))*\\s+(?:want|wanted|like|need|going|writing|wish|thought|tell|update|share|give|report|send|post|bring|fill|follow|let|loop|flag|note|ping|reach|circle|got|checked|looked|read|reviewed|investigated|went\\s+through|dug|traced|(?:an?\\s+|some\\s+)?(?:news|update|note))",
    '(?:regarding|about\\s+(?:the|your|this|that|our|my)|as\\s+for|fyi|as\\s+you\\s+asked)',
    VI.speak,
  ].join('|')})${WORD_END}`,
  'iu',
);
const POINTS_AHEAD = new RegExp(
  `${WORD_START}(?:below|as\\s+follows|the\\s+following|${VI.ahead})(?:\\s+(?:${VI.tail}))*\\s*$`,
  'iu',
);
const STEP_LEAD = new RegExp(
  `^(?:(?:first(?:ly)?|then|next|finally|step\\s*\\d|${VI.step})${WORD_END}|\\d+[.)]\\s)`,
  'iu',
);
const SUBORDINATE = new RegExp(`${WORD_START}(?:where|what|how|whether|why|when)\\s.*$`, 'iu');

const PICTOGRAPH =
  /\p{Extended_Pictographic}|\p{Emoji_Modifier}|\u200D|\uFE0F|:[a-z][a-z0-9_+-]*:/gu;
const CLAUSE_BREAK = /[,.!?;:…—–]+|\s-\s/u;
const NAMED = /^\p{Lu}\p{Ll}*$/u;

function courtesyOnly(clause: string): boolean {
  const words = clause.trim().split(/\s+/u).filter(Boolean);
  const lower = words.map((w) => w.toLocaleLowerCase('vi'));
  const polite = (w: string, i: number) =>
    GREETING_WORDS.has(lower[i] as string) || w.startsWith('@') || (i > 0 && NAMED.test(w));
  return words.every(polite) || (COURTESY_LEAD.test(lower.join(' ')) && !OUTCOME_WORD.test(clause));
}

const clausesOf = (line: string): string[] =>
  line
    .replace(PICTOGRAPH, ' ')
    .split(CLAUSE_BREAK)
    .map((c) => c.trim())
    .filter(Boolean);

export const greetingOnly = (line: string): boolean => clausesOf(line).every(courtesyOnly);

export interface LeadReading {
  outcome: boolean;
  act: boolean;
  content: boolean;
}

// a clause states an outcome when it holds a predicate about the work (a state, a result, a number, an answer), not about the message
export function readLead(line: string): LeadReading {
  const lead = { outcome: false, act: false, content: false };
  for (const clause of clausesOf(line)) {
    if (courtesyOnly(clause)) continue;
    if (SPEAKER_ACT.test(clause) || POINTS_AHEAD.test(clause) || TOPIC.test(clause))
      lead.act = true;
    else if (STEP_LEAD.test(clause) || statesIn(clause.replace(SUBORDINATE, 'that'))) {
      return { ...lead, outcome: true };
    } else lead.content = true;
  }
  return lead;
}

const statesIn = (clause: string): boolean => OUTCOME_WORD.test(clause) || STATE.test(clause);

const pointsOnward = (line: string): boolean => /:\s*$/u.test(line) || POINTS_AHEAD.test(line);

export function outcomeNotFirst(lines: readonly string[], asks: boolean): boolean {
  const first = lines[0]?.trim() ?? '';
  if (greetingOnly(first)) return lines.length > 1;
  if (asks || (!/\p{L}{2}\S*\s+\S/u.test(first) && !pointsOnward(first))) return false;
  const lead = readLead(first);
  if (lead.outcome) return false;
  return lines.length > 1 || pointsOnward(first) || (lead.act && !lead.content);
}
