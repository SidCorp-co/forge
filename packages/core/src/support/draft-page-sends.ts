// A draft that sends the owner to a page to enter or approve what an agent could carry on his word
// (ISS-2413 c6, FB-1912: orvio's master asked him to approve three drafted writes on the approvals page).
// A fact the draft check names, never a refusal: the agent rewrites it or posts it as it is.

// biome-ignore format: the Vietnamese words stay on the one line the language directive covers
const VI = { page: 'trang|đường dẫn|liên kết|nút|bấm|nhấn|mở|vào mục', act: 'duyệt|phê duyệt|mật khẩu', you: 'anh|chị|bạn|vui lòng|hãy|giúp|nhờ' }; // i18n-allow: the words a room's post is written in

const word = (list: string) => new RegExp(`(?<![\\p{L}])(?:${list})(?![\\p{L}])`, 'iu');

const PAGE = word(
  `page|link|button|click|press|tap|open|go to|visit|approvals|needs you|settings|${VI.page}`,
);
const URL = /https?:\/\//i;
const ACT = word(`approve|approval|approvals|password|passcode|credentials?|${VI.act}`);
const YOU = word(`please|you|your|${VI.you}`);
const IMPERATIVE =
  /^(?:please\s+)?(?:open|go|click|press|tap|visit|approve|enter|confirm|fill|type)\b/i;

const QUOTE_MAX = 120;

/** Each sentence of `text` that sends its reader to a page to enter or approve something. */
export function pageSendsIn(text: string): string[] {
  const sentences = text
    .split(/\n|(?<=[.!?])\s+/u)
    .map((s) => s.trim())
    .filter(Boolean);
  const sends = sentences.filter(
    (s) => (PAGE.test(s) || URL.test(s)) && ACT.test(s) && (YOU.test(s) || IMPERATIVE.test(s)),
  );
  if (sends.length === 0) return [];
  const quoted = sends
    .map((s) => `"${s.length > QUOTE_MAX ? `${s.slice(0, QUOTE_MAX - 1)}…` : s}"`)
    .join(', ');
  return [
    `sends the owner to a page to enter or approve: ${quoted}; carry it on his word instead: ask for his word here and make the act as his (support.owner_forge_act, or the master-rulings door), a test account is the project's to make and store itself, and only a value he alone holds goes through a secret link for that one field`,
  ];
}
