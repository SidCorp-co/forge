// The words and marks the room reply rules count in the database and in a test with ONE source each
// (`reply-metrics.ts`, ISS-1534, ISS-1535): every pattern is written in the subset both Postgres (ARE)
// and JavaScript read the same (no word-boundary escapes, no lookaround), so the database counts a
// reply and a test counts a planted one with the same words. Only a yes, a no or a count leaves the
// database; no reply's words do.

/**
 * The phrases of a reply that opens on where it read, not on the outcome: the record the agent read, the
 * moment it read, a release's number (`0.14.0`, `v2.3`) or the release ledger. One source, read by
 * JavaScript and by Postgres alike (ARE: no word-boundary escapes, no lookaround), so the database counts
 * a reply and a test counts a planted one with the same words.
 */
export const LEDGER_PATTERN = [
  'theo\\s+bản\\s+ghi', // i18n-allow: the Vietnamese phrasing being counted
  'bản\\s+ghi\\s+em\\s+đọc', // i18n-allow: the Vietnamese phrasing being counted
  'em\\s+đã\\s+ghi\\s+nhận', // i18n-allow: the Vietnamese phrasing being counted
  'according\\s+to\\s+the\\s+records?',
  'as\\s+of\\s+[0-9]{1,2}:[0-9]{2}',
  'lúc\\s+[0-9]{1,2}:[0-9]{2}', // i18n-allow: the Vietnamese phrasing being counted
  '[0-9]+\\.[0-9]+\\.[0-9]+',
  'v[0-9]+\\.[0-9]+',
  'phiên\\s+bản\\s+[0-9]', // i18n-allow: the Vietnamese phrasing being counted
  'release\\s+ledger',
  'sổ\\s+release', // i18n-allow: the Vietnamese phrasing being counted
].join('|');

/** A doubt about what the agent did not check, open or see: the line that is said once, last, and only where it changes what a person must do. */
export const HEDGE_PATTERN = [
  'chưa\\s+(?:kiểm|xem|mở|xác\\s+nhận)', // i18n-allow: the Vietnamese phrasing being counted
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
