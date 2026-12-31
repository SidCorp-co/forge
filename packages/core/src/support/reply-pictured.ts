import { RECOMMENDS, REPLY_SHAPE_LINE } from './reply-audit/hard-shape.js';

// biome-ignore format: the Vietnamese words stay on the one line the language directive covers
const VI = { mark: 'xong\\s+(?:thì|lại)|sau\\s+đó|tiếp\\s+theo|tiếp\\s+đến|cuối\\s+cùng|đầu\\s+tiên|trước\\s+tiên|sau\\s+khi|bước\\s*(?:\\d+|một|hai|ba|bốn)', closing: 'ạ|nhé|nha|anh|chị|em|mà|đó|đấy|nhỉ|chứ|thì', from: 'từ', to: 'sang|đến|tới', noun: 'quy\\s+trình|các\\s+bước|luồng|trình\\s+tự', steps: '(?:qua|trong|gồm|có|mất)\\s+(?:hai|ba|bốn|năm|sáu|[2-9])\\s+bước', after: 'rồi', and: 'và|rồi', past: 'đã|vừa', hand: 'chuyển|gửi|đưa|giao|nộp|trình|trả(?!\\s+lời)|báo', toward: 'cho|sang|lên|đến|tới', act: 'kiểm(?:\\s+(?:tra|đếm|kê))?|đếm|duyệt|ký|soạn|lập|tạo|(?<!đăng\\s+)nhập|nhận|gửi|chuyển|nộp|trả|lấy|đặt|chờ|đợi|gặp|thanh\\s+toán|đăng\\s+ký|xác\\s+nhận|đóng\\s+gói|giao|quét|phân\\s+loại|xếp|ghi|cập\\s+nhật|xuất|lưu|khám|rửa|hoàn|đối\\s+soát|chốt|giữ|nghỉ|mở|dời|huỷ|hủy|thay|bán|mua|thêm|bỏ|tách|gộp|chạy|dừng|hoãn|tăng|giảm|miễn|gia\\s+hạn', subject: 'hoặc\\s+là|(?:anh|chị|em|bạn|mình|tôi|ta|chúng\\s+(?:ta|em|tôi|mình)|bên\\s+(?:em|mình)|ông|bà|cô|chú)\\s+(?:cũng\\s+)?(?:có\\s+thể|nên)', numbered: 'bước', place: 'từ|ở|tại|trên|trong|qua|bằng|với|vào', modal: 'có\\s+thể|nên', speaker: 'em|bên\\s+em|mình|chúng\\s+(?:tôi|em|ta)|ta|tôi', or: 'hoặc', value: 'hơn|nhiều|ít|các|những|cả|thứ|ngày|tuần|tháng|cỡ|size|loại|màu', opener: 'sau\\s+đó|tiếp\\s+theo|tiếp\\s+đến|cuối\\s+cùng|đầu\\s+tiên|trước\\s+tiên|bước\\s*(?:\\d+|một|hai|ba|bốn)|rồi', ask: '(?:cần|nhờ|mời)\\s+(?:bạn|anh|chị|em)|(?:bạn|anh|chị)\\s+(?:chạy|làm|mở|vào|kiểm|thử)', recommend: 'đề\\s+xuất|khuyên', screen: 'nút|màn\\s+hình|biểu\\s+tượng|góc\\s+(?:trên|dưới)|ô\\s+(?:nhập|tìm|chọn)|chuông(?:\\s+thông\\s+báo)?', press: 'bấm|nhấn|bật|tắt|tích|chọn', onto: 'trên|ở|tại|trong|vào|mở|là', negation: 'không|chưa|chẳng', view: 'cửa\\s+sổ|màn(?:\\s+hình)?|trang(?:\\s+(?:quản\\s+(?:lý|trị)|cài\\s+đặt))?|thẻ|tab|mục|menu', within: 'trong|vào|mở', back: '(?:báo|gửi)\\s+(?:lại\\s+)?(?:mình|em|tôi)', command: 'lệnh', choice: '(?:hai|ba|2|3)\\s+(?:cách|phương\\s+án|lựa\\s+chọn|hướng)|(?:phương\\s+án|cách)\\s+(?:1|một|a)\\b[\\s\\S]*?(?:phương\\s+án|cách)\\s+(?:2|hai|b)|một\\s+là[^\\n]*hai\\s+là' }; // i18n-allow: the Vietnamese words of a step opener, a request to the reader, a recommendation, a screen element, a press, a place on a screen, a view, a step, a closing particle, a from-to move, a flow name, a process in steps, a joiner, a past mark, a handover, its direction, an action verb, a choice frame, a modal, the speaker, an or, a value, a choice, a numbered step, a place, where a menu is opened, a report back and a command

const WORD_START = '(?<![\\p{L}\\p{N}_])';
const WORD_END = '(?![\\p{L}\\p{N}_])';
const VIETNAMESE = /[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/iu; // i18n-allow: the letters only Vietnamese writes

const MARK_ANYWHERE = new RegExp(
  `${WORD_START}(?:then|step\\s*(?:\\d+|one|two|three|four)|${VI.mark}|${VI.after}(?=\\s+(?!(?:${VI.closing})${WORD_END})\\p{L}))${WORD_END}`,
  'giu',
);
const MARK_CLAUSE_START = new RegExp(
  `(?:^|[\\n,.;:!?—–]|${WORD_START}and)\\s*(?:first(?:ly)?|next|finally|lastly|afterwards|after|once)${WORD_END}(?!\\s+(?:week|month|year|day|time|release|sprint)${WORD_END})`,
  'giu',
);
const ARROW = /->|=>|[→⇒⇨⟶⟹➔➜➝➞➡⮕⭢›»]/gu;
const HANDOVER_VERBS =
  'goes|go|went|moves|move|moved|passes|pass|passed|sends|send|sent|hands|hand|handed|forwards|forward|forwarded|routes|route|routed|brings|bring|returns|return|submits|submit|escalates|escalate';
const MOVE = new RegExp(
  `${WORD_START}(?:(?:${HANDOVER_VERBS})(?:\\s+(?!(?:to|from)${WORD_END})[\\p{L}'’]+){0,3}?\\s+(?:on\\s+|back\\s+|over\\s+)?to|(?:${VI.hand})(?:\\s+\\p{L}+){0,2}?\\s+(?:${VI.toward}))${WORD_END}`,
  'giu',
);
const FROM = new RegExp(`${WORD_START}(?:from|${VI.from})${WORD_END}`, 'iu');
const TO = new RegExp(`${WORD_START}(?:to|${VI.to})${WORD_END}`, 'giu');
const NAMED_FLOW = new RegExp(
  `${WORD_START}(?:(?:work)?flows?|process|steps|path|route|pipeline|${VI.noun})${WORD_END}[^:\\n]{0,40}:(?!\\d)([^\\n]*)`,
  'iu',
);

const OR = new RegExp(`${WORD_START}(?:or|${VI.or})${WORD_END}`, 'giu');

const PROCESS_STEPS = new RegExp(
  `${WORD_START}(?:(?:in|takes?|took|across|over)\\s+(?:two|three|four|five|six|[2-9])\\s+steps(?!\\s+(?:back|forward|ahead|behind|away|closer))|shows?\\s+how(?!\\s+(?:many|much|long|often|far))|${VI.steps})${WORD_END}`,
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

const LEADER =
  'the|a|an|this|that|these|those|my|your|our|their|his|her|its|some|all|both|each|every|any|no|more|most|less|one|two|three|four|five|it|they|we|i|you|he|she';
const OBJECT_AHEAD = `(?:${LEADER}|them|him|me|us|by|to|at|for|in|on|into|from|with|up|out|off|back|down|over|through|online|onto)`;
const STATION_EN = new RegExp(
  `^(?:then\\s+)?(?!(?:${LEADER})${WORD_END})(?:\\p{Ll}+ed\\s+by|(?!\\p{Ll}+ed${WORD_END}|(?:sent|made|took|gave|got|wrote|ran|put|set|built|found|kept|paid|told|did|had|was|were)${WORD_END})\\p{Ll}+(?:\\s+(?:in|up|out|off|on))?\\s+${OBJECT_AHEAD})${WORD_END}`,
  'u',
);
const CLAUSE_EN = new RegExp(
  `^(?:(?:the|a|an|your|our|their|its|this|that|each|every)\\s+\\p{L}+(?:\\s+\\p{L}+)?\\s+(?:is|are|gets|get|\\p{Ll}+(?<![su])s(?=\\s+(?!(?:on|in|at|for|of|from|with|to|by)${WORD_END})\\p{L}))|(?:i|you|we|they|he|she)\\s+\\p{Ll}+)${WORD_END}`,
  'iu',
);
const ACT_VI = new RegExp(`${WORD_START}(?:${VI.act})${WORD_END}`, 'iu');
const PAST_VI = new RegExp(`${WORD_START}(?:${VI.past})${WORD_END}`, 'iu');
const ITEM_BREAK = new RegExp(
  `\\s*,\\s*(?:and\\s+|${VI.and}\\s+)?|\\s+(?:and|${VI.and})\\s+`,
  'iu',
);

const SENTENCE_BREAK = /(?<!\d)[.!?]+|[.!?]+(?!\d)|\n+/u;
const CLAUSE_BREAK = /(?<!\d)[.;!?]+|[.;!?]+(?!\d)|\n+/u;
const sentencesOf = (text: string): string[] => text.split(SENTENCE_BREAK).filter((s) => s.trim());
const wordCount = (text: string): number => text.trim().split(/\s+/u).filter(Boolean).length;
const QUOTED = /"[^"\n]*"|“[^”\n]*”/gu;

const NEGATED_VI = new RegExp(`${WORD_START}(?:${VI.negation})${WORD_END}`, 'iu');
const headOf = (item: string): string => item.trim().split(/\s+/u).slice(0, 6).join(' ');

function stationsIn(sentence: string): boolean {
  if (/\(\d+\)/u.test(sentence)) return false;
  const items = sentence
    .replace(QUOTED, 'x')
    .split(ITEM_BREAK)
    .filter((i) => i.trim());
  if (items.length < 3 || items.slice(1).some((i) => wordCount(i) > 8)) return false;
  const vi = VIETNAMESE.test(sentence);
  if ((vi && PAST_VI.test(sentence)) || count(OR, sentence) > 0) return false;
  const station = (i: string) =>
    vi
      ? ACT_VI.test(headOf(i)) && !NEGATED_VI.test(headOf(i))
      : STATION_EN.test(i.trim()) || CLAUSE_EN.test(i.trim());
  return items.slice(1).filter(station).length >= 2;
}

const NUMBERED_STEP = new RegExp(
  `^\\s*(?:\\d+[.)]|(?:step|${VI.numbered})\\s*\\d+\\s*:)\\s*(\\S.*)$`,
  'iu',
);
const COSTED = /\s-\s|[—–]/u;
const SUBJECT_ACTS = new RegExp(
  `^(?:(?:the|a|an|your|our|their|its|this|that|each|every)\\s+)?\\p{L}+(?:\\s+\\p{L}+)?\\s+(?!(?:is|was|has|does)${WORD_END})\\p{L}+(?<![su])s${WORD_END}`,
  'iu',
);

function actingStep(line: string): boolean {
  const step = NUMBERED_STEP.exec(line)?.[1] ?? '';
  if (!step || COSTED.test(step) || wordCount(step) > 16) return false;
  return (
    CLAUSE_EN.test(step) ||
    SUBJECT_ACTS.test(step) ||
    count(MOVE, step) > 0 ||
    ACT_VI.test(step.replace(/^\S+/u, ''))
  );
}

function numberedSteps(text: string): boolean {
  let run = 0;
  return text
    .split('\n')
    .filter((l) => l.trim())
    .some((l) => {
      run = actingStep(l) ? run + 1 : 0;
      return run >= 2;
    });
}

const ASKS_READER = new RegExp(
  `${WORD_START}(?:${VI.ask}|please|could\\s+you|can\\s+you|you\\s+(?:need|have)\\s+to)${WORD_END}`,
  'iu',
);
const RECOMMENDS_OPTION = new RegExp(`${WORD_START}(?:recommend|${VI.recommend})${WORD_END}`, 'iu');

function requestedSteps(text: string): boolean {
  const lines = text.split('\n').filter((l) => l.trim());
  return lines.some((head, i) => {
    if (!/:\s*$/u.test(head) || /\?/u.test(head) || !ASKS_READER.test(head)) return false;
    const steps = lines.slice(i + 1).filter((l) => NUMBERED_STEP.test(l));
    return (
      steps.length >= 2 &&
      !steps.some((l) => COSTED.test(l.replace(QUOTED, 'x')) || RECOMMENDS_OPTION.test(l))
    );
  });
}

const STEP_OPENER = new RegExp(
  `^\\s*(?:first(?:ly)?|then|next|finally|lastly|afterwards|step\\s*(?:\\d+|one|two|three|four)|${VI.opener})${WORD_END}`,
  'iu',
);

function sequencedIn(text: string): boolean {
  const sentences = sentencesOf(text);
  const told = (s: string) => VIETNAMESE.test(s) && PAST_VI.test(s);
  const untold = (s: string) =>
    s
      .split(';')
      .filter((c) => !told(c))
      .join(';');
  if (count(ARROW, text) >= 2 || sentences.some((s) => transitionsIn(untold(s)) >= 2)) return true;
  return transitionsIn(text) >= 2 && sentences.some((s) => STEP_OPENER.test(s));
}

const REPORT_BACK = new RegExp(
  `${WORD_START}(?:send\\s+(?:me|us)|report\\s+back|${VI.back})${WORD_END}`,
  'iu',
);
const FENCED = /```[^\n]*\n([\s\S]*?)(?:```|$)/gu;
const COMMANDS_NAMED = new RegExp(`${WORD_START}(?:commands?|${VI.command})${WORD_END}`, 'iu');
const COMMAND_LINE = /^\s*[a-z][\w.-]*\s+\S/u;
const commandLinesIn = (text: string): number =>
  [...text.matchAll(FENCED)]
    .flatMap((f) => (f[1] ?? '').split('\n'))
    .filter((l) => COMMAND_LINE.test(l)).length;

/** Commands handed over in a fence are steps: reported back, or several the prose names as commands to approve. */
const procedureIn = (text: string): boolean =>
  /```/u.test(text) &&
  (REPORT_BACK.test(text) ||
    (commandLinesIn(text) >= 2 && COMMANDS_NAMED.test(text.replace(FENCED, ' '))));

export function flowIn(text: string): boolean {
  if (
    procedureIn(text) ||
    sequencedIn(text) ||
    numberedSteps(text) ||
    requestedSteps(text) ||
    PROCESS_STEPS.test(text) ||
    text.split(CLAUSE_BREAK).some(stationsIn)
  )
    return true;
  const laid = NAMED_FLOW.exec(text)?.[1] ?? '';
  return transitionsIn(laid) >= 1 || laid.split(',').filter((p) => p.trim()).length >= 3;
}

const UI_START = '(?<![\\p{L}\\p{N}_/])';
const UI_END = '(?![\\p{L}\\p{N}_/])';
const SCREEN_WORD = new RegExp(
  `${UI_START}(?:button|field|icon|tab|menu|dropdown|checkbox|screen|bell|top\\s+(?:left|right)|bottom\\s+(?:left|right)|(?:left|right)\\s+of|marked|${VI.screen})${UI_END}`,
  'iu',
);
const MENU_PATH = /(?:["'“*]*\p{L}[^\n→›»]{0,30}?\s*(?:->|[→›»])\s*){2,}["'“*]*\p{L}/u;
const MENU_STEP = new RegExp(
  `${WORD_START}(?:in|under|open|${VI.within})\\s+["'“*]*\\p{Lu}[^\\n›»]{0,25}?\\s*[›»]\\s*["'“*]*\\p{Lu}`,
  'u',
);
const LABEL = '(?:"[^"\\n]{1,40}"|“[^”\\n]{1,40}”|\\*\\*[^*\\n]{1,40}\\*\\*)';
const PRESS_LABEL = new RegExp(
  `${WORD_START}(?:click|tap|press|toggle|tick|${VI.press})${WORD_END}(?:\\s+[^\\s"“*]+){0,6}?\\s+${LABEL}`,
  'iu',
);
const ON_VIEW = new RegExp(
  `${WORD_START}(?:(?:${VI.onto})\\s+(?:${VI.view})\\s+["'“*]*\\p{Lu}|(?:on|in|under|open)\\s+the\\s+["'“*]*\\p{Lu}[\\p{L}\\p{N} &-]{0,25}\\s+(?:screen|page|tab|menu|dialog|panel)${WORD_END})`,
  'u',
);

export function screenIn(text: string): boolean {
  const said = text.replace(/`[^`\n]*`/gu, ' ');
  return (
    SCREEN_WORD.test(said) ||
    MENU_PATH.test(said) ||
    MENU_STEP.test(said) ||
    PRESS_LABEL.test(said) ||
    ON_VIEW.test(said)
  );
}

const LOOSE_FRAME = new RegExp(
  `${WORD_START}(?:either|we\\s+(?:can|could)|${VI.subject})${WORD_END}`,
  'iu',
);
const MODAL = new RegExp(
  `${WORD_START}(?:can|could|may|might|should|${VI.modal})${WORD_END}`,
  'iu',
);
const LOOSE_VALUE = new RegExp(
  `^(?:\\d|(?:more|less|fewer|so|the|a|an|other|others|both|all|any|several|${VI.value})${WORD_END})`,
  'iu',
);
const VALUE = new RegExp(
  `^(?:\\d|\\p{Lu}|(?:${LEADER}|so|other|others|several|next|later|tomorrow|today|tonight|by|to|at|for|in|on|from|with|without|via|${VI.value})${WORD_END})`,
  'u',
);
const ACTION_HEAD = new RegExp(
  `^(?:keep|wait|send|move|open|close|cancel|delay|skip|add|drop|hold|leave|stop|start|run|switch|merge|split|ship|book|order|buy|sell|use|try|call|ask|push|pull|extend|replace|return|refund|remove|change|fix|build|make|take|give|put|set|go|stay|pause|postpone|hire|train|raise|lower|cut|share|post|print|restock|reorder|retry|roll|revert|accept|decline|reject|approve|waive|charge|offer|${VI.act})${WORD_END}`,
  'iu',
);
const OBJECT_LED = new RegExp(`^\\p{Ll}+\\s+(?:${LEADER}|them|him|me|us)${WORD_END}`, 'u');
const NAMED_CHOICE = new RegExp(
  `${WORD_START}(?:(?:two|three|2|3)\\s+(?:ways|options|plans|choices|paths|approaches)|(?:plan|option)\\s+(?:a|1|one)\\b[\\s\\S]*?\\b(?:plan|option)\\s+(?:b|2|two)|one\\s+way\\b[^\\n]*\\b(?:another|the\\s+other)\\s+way|alternatively|${VI.choice})${WORD_END}`,
  'iu',
);

const NAME = /^(?:\p{Lu}[\p{L}\p{N}]*)[,;]?$/u;

const PLACE_HEAD = new RegExp(`${WORD_START}(?:${VI.place})(?:\\s+\\S+){1,2}\\s*$`, 'iu');

function looseAlternative(head: string, rest: string): boolean {
  const before = head.trim().split(/\s+/u).at(-1) ?? '';
  const words = rest.split(/[\s,;:]+/u).filter(Boolean);
  const names = NAME.test(before) && NAME.test(words[0] ?? '');
  const place = PLACE_HEAD.test(head) && words.length <= 3 && !ACT_VI.test(rest);
  return !LOOSE_VALUE.test(rest) && !names && !place && words.length >= 2;
}

function actionAlternative(rest: string): boolean {
  const conjunct = rest.split(/[,;:—–(]/u)[0] ?? '';
  if (conjunct.split(/\s+/u).filter(Boolean).length < 2 || VALUE.test(rest)) return false;
  return ACTION_HEAD.test(rest) || (!VIETNAMESE.test(rest) && OBJECT_LED.test(rest));
}

function alternativeAfter(framed: string, read: (head: string, rest: string) => boolean): boolean {
  return [...framed.matchAll(OR)].some((or) => {
    const head = framed.slice(0, or.index);
    const before = head.trim().split(/\s+/u).at(-1) ?? '';
    return !/\d/u.test(before) && read(head, framed.slice(or.index + or[0].length).trim());
  });
}

const ACTION_ANYWHERE = new RegExp(ACTION_HEAD.source.replace('^', WORD_START), 'iu');

const SPEAKER = new RegExp(`^\\s*(?:we|i|${VI.speaker})${WORD_END}`, 'iu');

const statedActions = (sentence: string): boolean =>
  SPEAKER.test(sentence) &&
  alternativeAfter(sentence, (_, rest) => actionAlternative(rest)) &&
  ACTION_ANYWHERE.test(sentence.split(OR)[0] ?? '');

const after = (re: RegExp, sentence: string): string | undefined => {
  const found = re.exec(sentence);
  return found ? sentence.slice(found.index + found[0].length) : undefined;
};

export function choiceIn(text: string): boolean {
  if (NAMED_CHOICE.test(text)) return true;
  return text.split(/[.?!\n]+/u).some((sentence) => {
    const loose = after(LOOSE_FRAME, sentence);
    if (loose !== undefined && alternativeAfter(loose, looseAlternative)) return true;
    const modal = after(MODAL, sentence);
    if (modal === undefined) return statedActions(sentence);
    return (
      !/^\s*be\b/iu.test(modal) && alternativeAfter(modal, (_, rest) => actionAlternative(rest))
    );
  });
}

// biome-ignore format: the Vietnamese words stay on the one line the language directive covers
const VI_ANSWER = { yes: 'duyệt|đồng\\s+ý|có|chốt|ok', no: '(?:chưa|không)(?:\\s+(?:duyệt|đồng\\s+ý))?|từ\\s+chối|hoãn|để\\s+sau' }; // i18n-allow: the Vietnamese answers of a yes/no block
const YES = new RegExp(`^(?:approve|yes|ok(?:ay)?|go(?:\\s+ahead)?|${VI_ANSWER.yes})$`, 'iu');
const NO = new RegExp(
  `^(?:not\\s+yet|no|decline|reject|wait|hold(?:\\s+off)?|${VI_ANSWER.no})$`,
  'iu',
);
const OPTION_MARK = /^\s*(?:[-*•]|\(?(?:[1-9]|[a-d])[.)])\s+/iu;
const ANSWER_END = /\s[-:]\s|[—–:→(,.!]|->|=>/u;

const answerOf = (option: string): string =>
  (option.replace(OPTION_MARK, '').split(ANSWER_END)[0] ?? '').replace(/[*_]/gu, '').trim();

const yesOrNo = (options: readonly string[]): boolean => {
  const answers = options.map(answerOf);
  return (
    options.length === 2 && answers.some((a) => YES.test(a)) && answers.some((a) => NO.test(a))
  );
};

/**
 * Whether a post walks a flow, its option block aside: an approve-or-decline pair (FB-1859), or numbered
 * options with one recommended and a reply line (FB-1863), are choices, never steps; an option that
 * itself walks a flow still counts.
 */
export function blockFlowIn(text: string, options: readonly string[]): boolean {
  const asked = options.length >= 2 && RECOMMENDS.test(text) && REPLY_SHAPE_LINE.test(text);
  const pair = yesOrNo(options);
  if (!pair && !asked) return flowIn(text);
  const rest = text
    .split('\n')
    .filter((l) => !options.includes(l))
    .join('\n');
  return flowIn(rest) || (!pair && options.some((o) => flowIn(o.replace(OPTION_MARK, ''))));
}
