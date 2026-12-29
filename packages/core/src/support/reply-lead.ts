// What the first line of a room post states (guide `room-reply`): it passes only on an outcome, never on a word list of openers.

// biome-ignore format: the Vietnamese words stay on the one line the language directive covers
const VI = { address: 'anh|chị|em|bạn|ạ|mọi người|cả nhà|nhé|nha', greet: 'xin|chào|dạ|vâng|cảm|ơn|ơi|kính|gửi', courtesy: 'xin\\s+chào|chào|kính\\s+gửi|cảm\\s+ơn|cám\\s+ơn|xin\\s+lỗi|chúc|xin\\s+phép', outcome: 'xong|lên|sửa|chạy|(?<!xin\\s+)lỗi|hỏng|hoàn\\s+thành|phát\\s+hành|khắc\\s+phục|ổn|bình\\s+thường|trở\\s+lại', state: 'đã|xong|được|rồi|giờ|là|có\\s+thể|đang|vẫn|chưa|không|sẽ|nằm|hết', yes: 'có|không|chưa|đúng|rồi|chuẩn', count: 'hai|ba|bốn|năm|sáu|bảy|tám|chín|mười', item: 'điểm|việc|ý|tin|vấn\\s+đề|chuyện|thông\\s+tin', speak: '(?:em|mình|tôi|chúng\\s+(?:em|tôi)|bên\\s+em)\\s+(?:xin\\s+(?:phép\\s+)?)?(?:(?:muốn|sẽ|đã|vừa)\\s+)?(?:báo|gửi|cập\\s+nhật|thông\\s+báo|chia\\s+sẻ|có\\s+tin|nhắn|nói|tóm\\s+tắt|kiểm\\s+tra|xem|rà|đọc|tìm\\s+hiểu|nhận(?:\\s+được)?)', ahead: 'như\\s+sau|sau\\s+đây|dưới\\s+đây|bên\\s+dưới', tail: 'ạ|nhé|nha|anh|chị', step: 'sau\\s+đó|bước\\s*\\d', first: 'trước\\s+(?:hết|tiên)|đầu\\s+tiên', frame: 'như\\s+đã\\s+\\p{L}+|tiếp\\s+(?:nối|theo)|(?:dưới|sau)\\s+đây|nhân\\s+tiện|(?:(?:phần|phía)\\s+)?(?:bên\\s+)?dưới\\s+(?:là|đây)', report: 'gửi|chia\\s+sẻ|chuyển|nộp', info: 'kết\\s+quả|số\\s+liệu|báo\\s+cáo|thông\\s+tin|tóm\\s+tắt|bảng|danh\\s+sách', want: '(?:muốn|tò\\s+mò)\\s+(?:biết|nghe|xem)|sẵn\\s+sàng|đoán\\s+xem', date: 'thứ|tháng|ngày', numeral: 'một|giêng|hai|ba|tư|bốn|năm|lăm|sáu|bảy|tám|chín|mười|mươi|mốt|chạp', thank: 'cảm\\s+ơn|cám\\s+ơn', owed: 'đã|vì|về|vừa|giúp', post: 'báo\\s+cáo|tin\\s+nhắn|bản\\s+tin|tin|bài|cập\\s+nhật|tóm\\s+tắt', holds: 'gồm|bao\\s+gồm|có|chia\\s+(?:làm|thành)', parts: 'phần|mục|ý|điểm|việc|nội\\s+dung' }; // i18n-allow: the Vietnamese words of an address, a greeting, a courtesy, a state, an answer, a count, a message item, a speaker's own act, a pointer ahead, a step, a frame, a report of information, a teaser, a weekday, month or day, and the numerals naming one, a thanks and what it thanks for, a post and the parts it holds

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

const THANKS_LEAD = new RegExp(
  `^${POLITE_PREFIX}(?:(?:many\\s+)?thanks|thank(?:\\s+you)?|${VI.thank})(?=\\s)`,
  'iu',
);
const THANKED_FOR = new Set(`for|because|${VI.owed}`.split('|'));
const THANKS_FILLER = new Set(['so', 'much', 'very', 'again', 'a', 'lot', 'nhiều', 'rất']); // i18n-allow: Vietnamese words of 'very much'

function thanksFor(clause: string): boolean {
  const lead = THANKS_LEAD.exec(clause.trim());
  if (!lead) return false;
  const words = clause.trim().slice(lead[0].length).split(/\s+/u).filter(Boolean);
  const lower = words.map((w) => w.toLocaleLowerCase('vi'));
  const object = lower.findIndex(
    (w, i) => !GREETING_WORDS.has(w) && !THANKS_FILLER.has(w) && !NAMED.test(words[i] as string),
  );
  return object >= 0 && THANKED_FOR.has(lower[object] as string);
}

const PREPOSITION = '(?:on|of|in|for|about|with|to|from|at|by|over|into|re)';
const NOT_PREP = `(?!${PREPOSITION}${WORD_END})`;
const VERB_BARE = `${NOT_PREP}\\p{L}+(?=\\s+\\S)`;
const VERB_S = `${NOT_PREP}\\p{L}+(?<![su])s(?=\\s+\\S)`;
const MONTH =
  'january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec';
const DATED = `(?<!(?:${VI.date}|${MONTH})(?:\\s+(?:${VI.numeral}))*\\s+)`;
const COUNTED = `(?:${DATED}\\d+(?:[.,:]\\d+)?\\s*(?:%|(?!(?:(?:st|nd|rd|th)?\\s*(?:${MONTH})|things|points|items|updates|notes|topics|questions|matters|bits|${VI.item})${WORD_END})\\p{L})|${DATED}(?:two|three|four|five|six|seven|eight|nine|ten|${VI.count})\\s+(?!(?:${VI.tail}|things|points|items|updates|notes|topics|questions|matters|bits|${VI.item})${WORD_END})\\p{L})`;
const STATE = new RegExp(
  [
    `${WORD_START}(?:is|are|was|were|be|been|has|have|had|will|can|could|does|did|should|would|may|might|must|cannot|now|still|already|again|no\\s+longer|nothing|none)${WORD_END}`,
    `${WORD_START}(?:\\p{L}+n['’]t|\\p{L}+['’](?:re|ve|ll)|(?:it|that|there|everything|nothing)['’]s)${WORD_END}`,
    `${WORD_START}(?:\\p{L}{3,}ed|done|gone|broken|written|shown|taken|given|seen|sent|built|made|found|lost|paid|kept|stuck|went|came|ran|got|took|began|fell|rose|broke|became|gave|held|stood)${WORD_END}`,
    `${WORD_START}(?<!${WORD_START}${PREPOSITION}\\s+)(?:(?:the|a(?!\\s+(?:few|couple|lot|bit|little|number|handful)${WORD_END})|an|this|that|your|our|its|their|my|every|each|no)\\s+${NOT_PREP}\\p{L}+(?:\\s+${NOT_PREP}\\p{L}+)?|it|this|that|everything|nothing|one)\\s+${VERB_S}`,
    `^\\p{L}+(?<![su])s\\s+${VERB_BARE}`,
    `${WORD_START}${COUNTED}`,
    `${WORD_START}(?:${VI.state})${WORD_END}`,
    `^(?:yes|yeah|yep|no|nope|correct|right|sure|true|exactly|indeed|absolutely|\\d+|one|two|three|four|five|six|seven|eight|nine|ten|${VI.yes}|${VI.count})(?:\\s+(?:${VI.tail}))*$`,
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
    "(?:i|we)(?:['’](?:d|ll|m|ve|re)|\\s+(?:would|will|am|are|have|had|just|also|quickly))*\\s+(?:want|wanted|like|need|going|writing|wish|thought|tell|update|share|give|report|send|post|bring|fill|follow|let|loop|flag|note|ping|reach|circle|got|received|checked|looked|read|reviewed|investigated|went\\s+through|dug|traced|(?:an?\\s+|some\\s+)?(?:news|update|note))",
    '(?:regarding|about\\s+(?:the|your|this|that|our|my)|as\\s+for|fyi|as\\s+you\\s+asked)',
    '(?:got|received)\\s+your',
    VI.speak,
  ].join('|')})${WORD_END}`,
  'iu',
);
const POINTS_AHEAD = new RegExp(
  `${WORD_START}(?:below|as\\s+follows|the\\s+following|${VI.ahead})(?:\\s+(?:${VI.tail}))*\\s*$`,
  'iu',
);
const STEP_LEAD = new RegExp(
  `^(?:(?:then|next|finally|step\\s*\\d|${VI.step})${WORD_END}|\\d+[.)]\\s)`,
  'iu',
);
const FIRST_LEAD = new RegExp(
  `^(?:first(?:ly)?|to\\s+(?:start|begin)|${VI.first})${WORD_END}\\s*`,
  'iu',
);
const FRAME_HEAD = new RegExp(
  `^(?:just\\s+)?(?:as\\s+(?:(?:you|we|i)\\s+)?(?:\\p{L}+ed|said|told|known|know|shown|usual)|(?:following|further)\\s+(?:up|on|to)|picking\\s+(?:this|it)\\s+up|(?:below|attached|enclosed|here)\\s+(?:is|are)|below\\s+(?:you(?:['’]ll|\\s+(?:will|can|may))\\s+(?:find|see)|(?:we|i)(?:['’]ve|\\s+have)\\s+\\p{L}+)|${VI.frame})${WORD_END}`,
  'iu',
);
const INFO_PASSED = new RegExp(
  `${WORD_START}(?:sent|sends|shared|shares|forwarded|posted|passed\\s+on|delivered|${VI.report})(?:\\s+[\\p{L}'’-]+){0,4}?\\s+(?:results?|numbers|figures|reports?|summary|details|data|findings|breakdown|${VI.info})${WORD_END}`,
  'iu',
);
const CONTENTS = new RegExp(
  `^(?:(?:the|this|my|our|today['’]s)\\s+)?(?:report|update|message|post|note|summary|reply|answer|${VI.post})(?:\\s+[\\p{L}'’]+){0,3}?\\s+(?:${VI.holds}|covers?|has|have|contains?|includes?|consists\\s+of|comes\\s+in)\\s+(?:\\d+|two|three|four|five|six|seven|eight|nine|ten|${VI.count})\\s+(?:${VI.parts}|parts?|sections?|points?|items?|things|topics|questions)${WORD_END}`,
  'iu',
);
const TEASER = new RegExp(
  `${WORD_START}(?:(?:want|wanna|like|care|keen|curious|wondering|ready)${WORD_END}.{0,30}?${WORD_START}(?:know|hear|see|find\\s+out|learn)|ready\\s+for|curious|guess\\s+what|${VI.want})${WORD_END}`,
  'iu',
);

export const teases = (line: string): boolean => /\?\s*$/u.test(line.trim()) && TEASER.test(line);

const framesIn = (clause: string): boolean =>
  SPEAKER_ACT.test(clause) ||
  CONTENTS.test(clause) ||
  FRAME_HEAD.test(clause) ||
  POINTS_AHEAD.test(clause) ||
  TOPIC.test(clause) ||
  (INFO_PASSED.test(clause) && !/\d/u.test(clause));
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
  return (
    words.every(polite) ||
    thanksFor(clause) ||
    (COURTESY_LEAD.test(lower.join(' ')) && !OUTCOME_WORD.test(clause))
  );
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

export function readLead(line: string): LeadReading {
  const lead = { outcome: false, act: false, content: false };
  for (const clause of clausesOf(line)) {
    if (courtesyOnly(clause)) continue;
    const rest = clause.replace(FIRST_LEAD, '');
    if (!rest) continue;
    if (framesIn(rest)) lead.act = true;
    else if (
      rest !== clause ||
      STEP_LEAD.test(rest) ||
      statesIn(rest.replace(SUBORDINATE, 'that'))
    ) {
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
  if (teases(first)) return true;
  if (asks || !/\p{L}{2}/u.test(first)) return false;
  const lead = readLead(first);
  if (lead.outcome) return false;
  return lines.length > 1 || pointsOnward(first) || (lead.act && !lead.content);
}
