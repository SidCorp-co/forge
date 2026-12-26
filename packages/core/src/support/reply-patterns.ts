// Postgres (ARE) and JavaScript must read every pattern alike: no word-boundary escapes, no lookaround.

// Words also a product's own ("Master CRM") are read only as the machinery's actor or name.
const L = '(?:^|[^a-zà-ỹ0-9])'; // i18n-allow: the Vietnamese letters a word boundary stands for
const R = '(?:$|[^a-zà-ỹ0-9])'; // i18n-allow: the Vietnamese letters a word boundary stands for
const CAPACITY_WORDS = [
  `${L}builders?${R}`,
  `${L}một\\s+việc\\s+một\\s+lúc${R}`, // i18n-allow: the Vietnamese phrasing being counted
  `${L}giới\\s+hạn\\s+(?:builder|xây|số\\s+builder)`, // i18n-allow: the Vietnamese phrasing being counted
  `${L}(?:build|builder|delivery)\\s+(?:limit|capacity|slots?|concurrency)${R}`,
  `${L}(?:ai|llm|token|usage|model|claude)\\s+(?:quota|budget|limit)${R}`,
  `${L}(?:rate|message)\\s+limits?${R}`,
  `${L}(?:room|channel|group|bot)\\s+(?:config(?:uration)?|settings?)${R}`,
  `${L}cấu\\s+hình\\s+(?:của\\s+)?(?:phòng|nhóm|kênh|bot)${R}`, // i18n-allow: the Vietnamese phrasing being counted
  `${L}giới\\s+hạn\\s+(?:tin\\s+nhắn|token|mô\\s+hình)${R}`, // i18n-allow: the Vietnamese phrasing being counted
];
export const CAPACITY_PATTERN = CAPACITY_WORDS.join('|');
export const PROCESS_WORDS_PATTERN = [
  `${L}sổ\\s+phát\\s+hành${R}`, // i18n-allow: the Vietnamese phrasing being counted
  `${L}ghi\\s+nhận${R}`, // i18n-allow: the Vietnamese phrasing being counted
  `${L}bản\\s+ghi${R}`, // i18n-allow: the Vietnamese phrasing being counted
  `${L}verdict${R}`,
  `${L}landing${R}`,
  `${L}commit${R}`,
  `${L}phiên\\s+(?:làm\\s+việc|chạy|agent|master|xử\\s+lý)${R}`, // i18n-allow: the Vietnamese phrasing being counted
  `${L}nhánh\\s+[a-z0-9]*[-_/][a-z0-9_/-]+`, // i18n-allow: the Vietnamese phrasing being counted
  `${L}(?:hỏi|với|cho|bên|của|the|our)\\s+master${R}`, // i18n-allow: the Vietnamese phrasing being counted
  `${L}master\\s+(?:đã|đang|sẽ|vừa|báo|nói|xác|trả|đọc|kiểm|bảo|said|has|is)${R}`, // i18n-allow: the Vietnamese phrasing being counted
  ...CAPACITY_WORDS,
].join('|');

export const VERSION_PATTERN = [
  '[0-9]+\\.[0-9]+\\.[0-9]+',
  'v[0-9]+\\.[0-9]+',
  'phiên\\s+bản\\s+[0-9]', // i18n-allow: the Vietnamese phrasing being counted
].join('|');

export const VERSION_QUESTION_PATTERN = [
  'version',
  'phiên\\s+bản', // i18n-allow: the Vietnamese phrasing being counted
  'which\\s+build',
  'build\\s+(?:nào|số)', // i18n-allow: the Vietnamese phrasing being counted
].join('|');

export const LEDGER_WORDS_PATTERN = [
  'theo\\s+bản\\s+ghi', // i18n-allow: the Vietnamese phrasing being counted
  'bản\\s+ghi\\s+em\\s+đọc', // i18n-allow: the Vietnamese phrasing being counted
  'em\\s+đã\\s+ghi\\s+nhận', // i18n-allow: the Vietnamese phrasing being counted
  'according\\s+to\\s+the\\s+records?',
  'as\\s+of\\s+[0-9]{1,2}:[0-9]{2}',
  'lúc\\s+[0-9]{1,2}:[0-9]{2}', // i18n-allow: the Vietnamese phrasing being counted
  'release\\s+ledger',
  'sổ\\s+release', // i18n-allow: the Vietnamese phrasing being counted
  PROCESS_WORDS_PATTERN,
].join('|');

export const LEDGER_PATTERN = `${LEDGER_WORDS_PATTERN}|${VERSION_PATTERN}`;

export const ledgerIn = (reply: string, question: string | null): boolean =>
  new RegExp(LEDGER_WORDS_PATTERN, 'i').test(reply) ||
  (new RegExp(VERSION_PATTERN, 'i').test(reply) &&
    !(question !== null && new RegExp(VERSION_QUESTION_PATTERN, 'i').test(question)));

export const HEDGE_PATTERN = [
  'chưa\\s+(?:tự\\s+)?(?:kiểm|xem|mở|xác\\s+nhận)', // i18n-allow: the Vietnamese phrasing being counted
  'không\\s+hứa', // i18n-allow: the Vietnamese phrasing being counted
  'không\\s+(?:kiểm|xem|mở)\\s+được', // i18n-allow: the Vietnamese phrasing being counted
  '(?:have|has|did|do)\\s*(?:not|n.t)\\s+(?:yet\\s+)?(?:checked?|looked|opened|seen|confirmed)',
  'not\\s+(?:yet\\s+)?(?:checked|confirmed|verified)',
].join('|');

export const ESCALATION_PATTERN = [
  'escalat', // escalate, escalated, escalation
  'chuyển\\s+(?:lên|cho)\\s+(?:team|đội|cấp|sếp|quản)', // i18n-allow: the Vietnamese phrasing being counted
  'báo\\s+(?:lên|cho)\\s+(?:team|đội|cấp|sếp|quản)', // i18n-allow: the Vietnamese phrasing being counted
  '(?:raised|passed|handed|forwarded)\\s+(?:it\\s+)?(?:up|on|over)?\\s*to\\s+(?:the|our)\\s+(?:team|master|owner|engineers?|developers?|management)',
].join('|');

export const RECOMMENDATION_PATTERN = [
  '\\*\\*[^*]+\\*\\*',
  'recommend',
  'khuyên', // i18n-allow: the Vietnamese phrasing being counted
  'đề\\s+xuất', // i18n-allow: the Vietnamese phrasing being counted
].join('|');

export const DECISION_PATTERN = '\\?(?:\\s|$)';

export const decisionsIn = (text: string): number =>
  (text.match(new RegExp(DECISION_PATTERN, 'g')) ?? []).length;

export const FLOW_STEP_PATTERN = '(^|\\n)[ \\t]*[0-9]+[.)][ \\t]';

export const FLOW_STEPS_MIN = 3;

export const isFlowAnswer = (text: string): boolean =>
  (text.match(new RegExp(FLOW_STEP_PATTERN, 'g')) ?? []).length >= FLOW_STEPS_MIN;
