// The words and marks the room reply rules count in the database and in a test with ONE source each
// (`reply-metrics.ts`, ISS-1534, ISS-1535): every pattern is written in the subset both Postgres (ARE)
// and JavaScript read the same (no word-boundary escapes, no lookaround), so the database counts a
// reply and a test counts a planted one with the same words. Only a yes, a no or a count leaves the
// database; no reply's words do.

/**
 * The words of our process a person in a users' room never reads (ISS-1561 6a, owner 2026-12-04): the
 * release ledger, a record "taken", a verdict, the master, a landing, a branch, a commit, a session.
 * Counted by the daily rule (`ledger_text`, which reads this inside `LEDGER_PATTERN`) and refused at the
 * door in a users' room (`process-words.ts`); the technical thread is no users' room. In the subset
 * Postgres and JavaScript both read: a letter class stands for the word boundary, and the words that
 * are also a product's own ("Master CRM") are read only as the machinery's actor or name.
 */
const L = '(?:^|[^a-zà-ỹ0-9])'; // i18n-allow: the Vietnamese letters a word boundary stands for
const R = '(?:$|[^a-zà-ỹ0-9])'; // i18n-allow: the Vietnamese letters a word boundary stands for
/** Capacity and delivery-setting talk, the owner's channel and never a client room's (ISS-1709, ISS-1717). */
const CAPACITY_WORDS = [
  `${L}builders?${R}`,
  `${L}một\\s+việc\\s+một\\s+lúc${R}`, // i18n-allow: the Vietnamese phrasing being counted
  `${L}giới\\s+hạn\\s+(?:builder|xây|số\\s+builder)`, // i18n-allow: the Vietnamese phrasing being counted
  `${L}(?:build|builder|delivery)\\s+(?:limit|capacity|slots?|concurrency)${R}`,
  // the model's quota and token budget are capacity talk too (ISS-1717, owner ruling 2026-12-09)
  `${L}(?:ai|llm|token|usage|model|claude)\\s+(?:quota|budget|limit)${R}`,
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

/**
 * A release's number (`0.14.0`, `v2.3`). Part of the ledger phrases (`LEDGER_PATTERN`) unless the person
 * asked which version runs (`ledgerIn`). One source, read by JavaScript and by Postgres alike (ARE: no
 * word-boundary escapes, no lookaround), so the database counts a reply and a test counts a planted one
 * with the same words.
 */
export const VERSION_PATTERN = [
  '[0-9]+\\.[0-9]+\\.[0-9]+',
  'v[0-9]+\\.[0-9]+',
  'phiên\\s+bản\\s+[0-9]', // i18n-allow: the Vietnamese phrasing being counted
].join('|');

/**
 * What marks a person's message as asking which version or build is running (ISS-1534, ISS-1535: the
 * 2026-12-08 sidpeak room asked four times and was told, which the rule read as four ledger replies). A
 * reply that names a version to a person who asked for it is the answer; one that volunteers it is the
 * ledger. In the subset Postgres and JavaScript both read.
 */
export const VERSION_QUESTION_PATTERN = [
  'version',
  'phiên\\s+bản', // i18n-allow: the Vietnamese phrasing being counted
  'which\\s+build',
  'build\\s+(?:nào|số)', // i18n-allow: the Vietnamese phrasing being counted
].join('|');

/** The ledger phrases that are no version number: counted whoever asked. */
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

/** Every phrase of a reply that opens on where it read: the words, and a version number whoever asked. */
export const LEDGER_PATTERN = `${LEDGER_WORDS_PATTERN}|${VERSION_PATTERN}`;

/**
 * Whether a reply carries ledger or version text, given the message it answers: the words always, a
 * version number only where the person did not ask which version runs. The database counts the same
 * (`reply-metrics.ts:readReplyRows`), so a test and a count agree.
 */
export const ledgerIn = (reply: string, question: string | null): boolean =>
  new RegExp(LEDGER_WORDS_PATTERN, 'i').test(reply) ||
  (new RegExp(VERSION_PATTERN, 'i').test(reply) &&
    !(question !== null && new RegExp(VERSION_QUESTION_PATTERN, 'i').test(question)));

/** A doubt about what the agent did not check, open or see: the line that is said once, last, and only where it changes what a person must do. */
export const HEDGE_PATTERN = [
  'chưa\\s+(?:tự\\s+)?(?:kiểm|xem|mở|xác\\s+nhận)', // i18n-allow: the Vietnamese phrasing being counted
  'không\\s+hứa', // i18n-allow: the Vietnamese phrasing being counted
  'không\\s+(?:kiểm|xem|mở)\\s+được', // i18n-allow: the Vietnamese phrasing being counted
  '(?:have|has|did|do)\\s*(?:not|n.t)\\s+(?:yet\\s+)?(?:checked?|looked|opened|seen|confirmed)',
  'not\\s+(?:yet\\s+)?(?:checked|confirmed|verified)',
].join('|');

/**
 * A reply that tells a person it handed the matter up or on: an escalation, which a users' room never
 * holds (the case door and the owner's channel carry it). One source for JavaScript and Postgres (ARE).
 */
export const ESCALATION_PATTERN = [
  'escalat', // escalate, escalated, escalation
  'chuyển\\s+(?:lên|cho)\\s+(?:team|đội|cấp|sếp|quản)', // i18n-allow: the Vietnamese phrasing being counted
  'báo\\s+(?:lên|cho)\\s+(?:team|đội|cấp|sếp|quản)', // i18n-allow: the Vietnamese phrasing being counted
  '(?:raised|passed|handed|forwarded)\\s+(?:it\\s+)?(?:up|on|over)?\\s*to\\s+(?:the|our)\\s+(?:team|master|owner|engineers?|developers?|management)',
].join('|');

/**
 * What marks a recommendation beside a decision: a bold span (the guide teaches the recommendation in
 * bold) or the word itself. A reply holds at least one per decision it asks. One source for JavaScript
 * and Postgres (ARE).
 */
export const RECOMMENDATION_PATTERN = [
  '\\*\\*[^*]+\\*\\*',
  'recommend',
  'khuyên', // i18n-allow: the Vietnamese phrasing being counted
  'đề\\s+xuất', // i18n-allow: the Vietnamese phrasing being counted
].join('|');

/**
 * A question mark that ends a sentence or a line: the one decision an ask puts to a person. One source,
 * read by JavaScript and by Postgres alike (ARE), so the database counts a reply's asks and a test
 * counts a planted one with the same pattern; a `?` inside an address is no ask.
 */
export const DECISION_PATTERN = '\\?(?:\\s|$)';

/** The decisions a reply asks of a person, as the database counts them. */
export const decisionsIn = (text: string): number =>
  (text.match(new RegExp(DECISION_PATTERN, 'g')) ?? []).length;

/**
 * A numbered step on a line of its own: three of them make the reply a walk through a flow (ISS-1534,
 * the picture-per-flow-answer count). One source for JavaScript and Postgres (ARE).
 */
export const FLOW_STEP_PATTERN = '(^|\\n)[ \\t]*[0-9]+[.)][ \\t]';

/** Numbered steps that make a reply a flow answer. */
export const FLOW_STEPS_MIN = 3;

/** Whether a reply walks through a flow: at least `FLOW_STEPS_MIN` numbered steps, as the database counts them. */
export const isFlowAnswer = (text: string): boolean =>
  (text.match(new RegExp(FLOW_STEP_PATTERN, 'g')) ?? []).length >= FLOW_STEPS_MIN;
