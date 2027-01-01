import { env } from '../../lib/env.js';
import { firstAssertedIn } from '../not-checked.js';
import { permissionTalkIn } from '../permission-talk.js';

/** A letter boundary: `\b` is ASCII-only, and Vietnamese words end in letters it does not know. */
const START = '(?<![\\p{L}\\p{N}_])';

const GRANT_TALK: readonly RegExp[] = [
  /(?:phòng|nhóm|room|vai\s+trò)\s+này\s+(?:không|chưa)\s+(?:cho|để)\s+(?:em|bot|mình|tôi)(?![\p{L}\p{N}_])/iu, // i18n-allow: the Vietnamese phrasing being recorded
  /(?:vai\s+trò|quyền(?:\s+hạn)?)\s+của\s+(?:em|bot|mình)(?![\p{L}\p{N}_])/iu, // i18n-allow: the Vietnamese phrasing being recorded
  /\bthis\s+(?:room|group|channel|role)\s+(?:does\s+not|doesn't|won't|will\s+not)\s+(?:let|allow)\s+me\b/i,
  /\bmy\s+(?:role|grants?|permissions?)\b/i,
];

export function grantTalkIn(text: string): string | null {
  const screened = permissionTalkIn(text);
  if (screened) return screened;
  for (const form of GRANT_TALK) {
    const found = form.exec(text);
    if (found) return found[0];
  }
  return null;
}

/** Not the agent's own act: "I will change the settings" tells what it does, and directs nobody. */
const NOT_SELF_VI = '(?<!(?:em|mình|tôi|bot)\\s+(?:sẽ\\s+|đã\\s+|vừa\\s+|đang\\s+)?)'; // i18n-allow: the Vietnamese first person a direction is told from
const NOT_SELF_EN = "(?<!\\bI(?:'ll|'ve|\\s+will|\\s+can|\\s+have)?\\s+)";

const DIRECTIONS: readonly RegExp[] = [
  new RegExp(`${START}(?:bấm|nhấn|ấn|click)\\s+(?:vào\\s+|chọn\\s+|nút\\s+)*["'“‘«]`, 'iu'), // i18n-allow: the Vietnamese phrasing being recorded
  new RegExp(
    `${START}${NOT_SELF_VI}(?:vào|mở|sửa|đổi|chỉnh)\\s+(?:lại\\s+)?(?:trang\\s+|phần\\s+|mục\\s+|màn\\s+hình\\s+)?(?:cài\\s+đặt|thiết\\s+lập|settings?|giao\\s+diện)`, // i18n-allow: the Vietnamese phrasing being recorded
    'iu',
  ),
  new RegExp(
    `${START}${NOT_SELF_VI}(?:tạo|ghi|thêm|gửi|nhập)\\s+(?:giúp\\s+|thẳng\\s+|trực\\s+tiếp\\s+|luôn\\s+)*(?:ở|trong|tại|vào)\\s+(?:mục|trang|phần|tab|màn\\s+hình)\\s`, // i18n-allow: the Vietnamese phrasing being recorded
    'iu',
  ),
  new RegExp(
    `${NOT_SELF_EN}\\b(?:create|file|add|submit)\\s+(?:it|them|this|one)?\\s*(?:yourself\\s+)?(?:in|under|from)\\s+(?:the\\s+)?[\\w-]+\\s+(?:section|page|screen|tab)\\b`,
    'i',
  ),
  new RegExp(
    `${START}${NOT_SELF_VI}(?:bấm|nhấn|ấn)\\s+(?:vào\\s+|chọn\\s+|nút\\s+)*(?:chấp\\s+nhận|đồng\\s+ý|lưu|xác\\s+nhận|cho\\s+phép|\\p{Lu}[\\p{L}\\p{N}-]*)`, // i18n-allow: the Vietnamese phrasing being recorded
    'iu',
  ),
  new RegExp(
    `${START}${NOT_SELF_VI}(?:vào|mở|truy\\s+cập)\\s+https?://\\S*?(?:settings|installations?|permissions?|apps)(?![\\p{L}\\p{N}_])`, // i18n-allow: the Vietnamese phrasing being recorded
    'iu',
  ),
  new RegExp(
    `${NOT_SELF_EN}\\b(?:go\\s+to|open|visit|head\\s+to|navigate\\s+to)\\s+https?://\\S*?(?:settings|installations?|permissions?|apps)\\b`,
    'i',
  ),
  /\b(?:click|press|tap)\s+(?:on\s+)?(?:the\s+)?["'“‘]/i,
  /\b(?:click|press|tap)\s+(?:on\s+)?(?:the\s+)?[\w-]+(?:\s+[\w-]+)?\s+(?:button|link|tab)\b/i,
  new RegExp(
    `${NOT_SELF_EN}\\b(?:go\\s+to|open|visit|head\\s+to|navigate\\s+to)\\s+(?:the\\s+)?(?:[\\w-]+\\s+){0,3}?(?:installations?|permissions?)\\s+(?:page|screen|settings)\\b`,
    'i',
  ),
  new RegExp(
    `${NOT_SELF_EN}\\b(?:go\\s+to|open|head\\s+to|change|edit)\\s+(?:the\\s+)?(?:[\\w-]+\\s+){0,3}?(?:settings|page|screen|tab)\\b`,
    'i',
  ),
];

const FORGE_NAMED = /(?<![\p{L}\p{N}_-])forge(?![\p{L}\p{N}_-])/iu;

const EXTERNAL_NAMED =
  /(?<![\p{L}\p{N}_-])(?:github|gitlab|bitbucket|cloudflare|coolify)(?![\p{L}\p{N}_-])/iu;

export function uiDirectionIn(text: string, forgeRoom: boolean): string | null {
  const outside = EXTERNAL_NAMED.test(text);
  // a full stop inside an address ends no sentence: "https://github.com/org/settings" is one word
  for (const sentence of text.split(/(?<=[.!?…](?=\s)|\n)/u)) {
    // i18n-allow: the Vietnamese phrasing being recorded
    if (!forgeRoom && !outside && !FORGE_NAMED.test(sentence)) continue;
    for (const form of DIRECTIONS) {
      const found = form.exec(sentence);
      if (found) return found[0];
    }
  }
  return null;
}

const hostOf = (url: string | undefined): string | null => {
  if (!url) return null;
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return null;
  }
};

export function apiHosts(): string[] {
  const web = new Set(
    [env.APP_BASE_URL, ...env.CORS_ORIGINS.split(',').map((o) => o.trim())]
      .map(hostOf)
      .filter((h): h is string => h !== null),
  );
  const api = [env.PUBLIC_API_BASE_URL, env.OAUTH_REDIRECT_BASE].map(hostOf);
  return [...new Set(api.filter((h): h is string => h !== null && !web.has(h)))];
}

const LINK = /https?:\/\/[^\s<>()"'`]+/giu;

export function apiHostLinkIn(text: string, hosts: readonly string[]): string | null {
  if (hosts.length === 0) return null;
  for (const [link] of text.matchAll(LINK)) {
    if (hosts.includes(hostOf(link) ?? '')) return link;
  }
  return null;
}

const RECORD_NOUN_VI = '(?:issue|release|bản\\s+phát\\s+hành|phiên\\s+bản|ticket)'; // i18n-allow: the Vietnamese nouns of a Forge record a claim names
const STATE_NOUN_VI =
  '(?:tài\\s+khoản|account|ô|trường|field|cấu\\s+hình|thiết\\s+lập|key|khóa|dịch\\s+vụ|service|nhà\\s+cung\\s+cấp|supplier|store|cửa\\s+hàng|API)'; // i18n-allow: the Vietnamese nouns of a setting a claim names
const STATE_CLAIMS: readonly RegExp[] = [
  new RegExp(
    `${START}(?:không|chưa|đã|vẫn|đang)\\s+(?:có|được)\\s+(?:sẵn\\s+)?${STATE_NOUN_VI}(?![\\p{L}\\p{N}_])`, // i18n-allow: the Vietnamese phrasing being recorded
    'iu',
  ),
  new RegExp(`${START}có\\s+sẵn\\s+${STATE_NOUN_VI}(?![\\p{L}\\p{N}_])`, 'iu'), // i18n-allow: the Vietnamese phrasing being recorded
  new RegExp(
    `${START}(?:đã|đang|chưa|vẫn)\\s+(?:được\\s+)?(?:bật|tắt|cấu\\s+hình|thiết\\s+lập|kích\\s+hoạt)(?![\\p{L}\\p{N}_])`, // i18n-allow: the Vietnamese phrasing being recorded
    'iu',
  ),
  /\b(?:has|have|had)\s+no\s+(?:[\w-]+\s+){0,3}?(?:account|field|setting|key|credential|service|supplier)s?\b/i,
  /\bthere\s+(?:is|are)\s+(?:no|already\s+an?|an?)\s+(?:[\w-]+\s+){0,3}?(?:account|field|setting|key|service|supplier)s?\b/i,
  /\b(?:is|are|was|were|isn['’]t|aren['’]t|wasn['’]t|weren['’]t)\s+(?:now\s+|already\s+|still\s+)?(?:not\s+)?(?:enabled|disabled|turned\s+on|turned\s+off|configured|set\s+up)\b/i,
  /\b(?:is|are|was|were|isn['’]t|aren['’]t|wasn['’]t|weren['’]t)\s+(?:now\s+|already\s+|still\s+)?(?:not\s+)?(?:on|off)\b(?=\s*(?:[.,;:!?)\n]|$)|\s+(?:as\s+of|at|since|now|again|yet|(?:on|in)\s+(?:staging|production|prod))\b)/i,
  /\b(?:issues?|tickets?|release|ISS-\d+|v?\d+\.\d+\.\d+)\b[^.!?\n]{0,60}?\b(?:is|are|was|were|has\s+been|have\s+been)\s+(?:all\s+|now\s+|already\s+|still\s+)?(?:not\s+)?(?:closed|open|shipped|deployed|released|live|merged)\b/i,
  new RegExp(
    `${RECORD_NOUN_VI}\\b(?:[^.!?\\n]|\\d\\.\\d){0,60}?(?:đã|đang|chưa|vẫn)\\s+(?:được\\s+)?(?:đóng|mở|deploy|release|merge|phát\\s+hành)(?![\\p{L}\\p{N}_])`, // i18n-allow: the Vietnamese phrasing being recorded
    'iu',
  ),
];

const DATED_CLAIMS: readonly RegExp[] = [
  /\b(?:as\s+of|(?:per|from|at)\s+(?:my|the)\s+(?:last|earlier|previous))\s+(?:\d{1,2}[:h]\d{2}(?:\s*UTC)?|\d{4}-\d{2}-\d{2}|read|check)\b[^.!?\n]{0,60}/i,
  new RegExp(
    `${START}(?:tính\\s+đến|theo\\s+lần\\s+(?:đọc|kiểm\\s+tra)\\s+(?:trước|gần\\s+nhất|lúc))(?![\\p{L}\\p{N}_])[^.!?\\n]{0,60}`, // i18n-allow: the Vietnamese "as of" being recorded
    'iu',
  ),
];

export function liveStateClaimIn(text: string): string | null {
  for (const form of [...STATE_CLAIMS, ...DATED_CLAIMS]) {
    const found = form.exec(text);
    if (found) return found[0].trim();
  }
  return null;
}

export function assertedStateClaimIn(text: string, extra: readonly RegExp[] = []): string | null {
  return firstAssertedIn(text, [...STATE_CLAIMS, ...DATED_CLAIMS, ...extra]);
}

const SERVED_CLAIMS: readonly RegExp[] = [
  new RegExp(
    `${START}(?:site|trang|website|server|máy\\s+chủ|môi\\s+trường|staging|production|prod)\\s+(?:nào\\s+)?(?:đang\\s+|đã\\s+|chưa\\s+|vẫn\\s+)?(?:chạy|dùng)\\s+(?:bản|phiên\\s+bản|version)(?![\\p{L}\\p{N}_])`, // i18n-allow: the Vietnamese phrasing being recorded
    'iu',
  ),
  new RegExp(
    `${START}(?:đang|vẫn)\\s+chạy\\s+(?:bản|phiên\\s+bản|version)(?![\\p{L}\\p{N}_])`, // i18n-allow: the Vietnamese phrasing being recorded
    'iu',
  ),
  /\b(?:no|every|all|any|none\s+of\s+the)\s+(?:sites?|servers?|environments?|stagings?|productions?)\s+(?:is\s+|are\s+|has\s+|have\s+)?(?:now\s+|yet\s+)?(?:running|serving|runs?|serves?|on)\s+(?:this\s+|the\s+|that\s+)?(?:version|build|release|v?\d)/i,
  /\b(?:is|are|was|were|still|now)\s+(?:running|serving)\s+(?:version|build|v?\d+\.\d+)/i,
];

const BEHAVIOUR_CLAIMS: readonly RegExp[] = [
  /\b(?:(?:is|are|now|already|still)\s+(?:working|fixed)|(?:now|already|still)\s+works|works\s+(?:correctly|fine|well|properly|as\s+expected|now)|(?:does\s+not|doesn['’]t)\s+work|not\s+working)\b/i,
  /\b(?:cleaned\s+up|removed|deleted|purged)\s+\d+\b/i,
  new RegExp(
    `${START}(?:(?:đã|đang|vẫn|chưa|không)\\s+hoạt\\s+động|hoạt\\s+động\\s+(?:tốt|đúng|bình\\s+thường|ổn)|chạy\\s+(?:đúng|tốt|ổn))(?![\\p{L}\\p{N}_])`, // i18n-allow: the Vietnamese phrasing being recorded
    'iu',
  ),
  new RegExp(`${START}(?:đã\\s+)?(?:dọn|xóa|xoá)\\s+(?:sạch\\s+)?\\d+`, 'iu'), // i18n-allow: the Vietnamese phrasing being recorded
];

export function servedClaimIn(text: string, extra: readonly RegExp[] = []): string | null {
  return firstAssertedIn(text, [...SERVED_CLAIMS, ...extra]);
}

export function behaviourClaimIn(text: string): string | null {
  return firstAssertedIn(text, BEHAVIOUR_CLAIMS);
}

const ACT_PLACE_VI = '(?:thread|luồng|kênh|channel|team|đội|master|owner|kỹ\\s+thuật)'; // i18n-allow: the Vietnamese places an act is reported landed in
const ACT_CLAIMS: readonly RegExp[] = [
  new RegExp(
    `${START}(?:đã|vừa)\\s+(?:được\\s+)?(?:báo|gửi|chuyển|nêu|hỏi|nhắn|đăng|raise|post|escalate)(?![\\p{L}\\p{N}_])[^.!?\\n]{0,60}?${ACT_PLACE_VI}(?![\\p{L}\\p{N}_])`, // i18n-allow: the Vietnamese phrasing being recorded
    'iu',
  ),
  /(?<!(?:\bnot|\bnever|\bbe|(?:\bnot|\bnever|n't)\s+(?:yet\s+)?been)\s+)\b(?:raised|posted|passed|forwarded|escalated|flagged|handed)\b[^.!?\n]{0,60}?\b(?:thread|channel|team|master|owner)s?\b/i,
];

export function actClaimIn(text: string): string | null {
  for (const form of ACT_CLAIMS) {
    const found = form.exec(text);
    if (found) return found[0].trim();
  }
  return null;
}

// "trường hợp", "thực hiện", "hiện có/tại" name no screen thing, and a purpose ("để", "nhằm") claims nothing // i18n-allow: the Vietnamese words being told apart
const SCREEN_THING_VI =
  '(?:mục|nút|ô|trường(?!\\s+hợp)|trang|tab|menu|màn\\s+hình|cột|biểu\\s+mẫu|form)'; // i18n-allow: the Vietnamese words for the things of a screen
const SCREEN_THING_EN =
  '(?:button|menu(?:\\s+item)?|field|tab|page|screen|column|link|item|option)';

const SCREEN_CLAIMS: readonly RegExp[] = [
  new RegExp(
    `${START}${SCREEN_THING_VI}\\s+(?:(?!(?<![\\p{L}])(?:để|nhằm)\\s)[^.!?;:\\n]){0,80}?(?:(?<![\\p{L}])(?<!thực\\s+)hiện(?!\\s+(?:có|tại|nay|giờ|thời))|hiển\\s+thị|xuất\\s+hiện|bị\\s+ẩn|ẩn\\s+đi|đang\\s+ẩn|nằm\\s+(?:ở|trong|dưới|trên))(?![\\p{L}\\p{N}_])`, // i18n-allow: the Vietnamese phrasing being recorded
    'iu',
  ),
  new RegExp(`${START}(?:sẽ\\s+)?thấy\\s+(?:ngay\\s+)?${SCREEN_THING_VI}(?![\\p{L}\\p{N}_])`, 'iu'), // i18n-allow: the Vietnamese phrasing being recorded
  new RegExp(
    `\\b${SCREEN_THING_EN}s?\\b[^.!?\\n]{0,80}?\\b(?:appears?|shows?\\s+up|is\\s+(?:now\\s+)?(?:shown|visible|hidden|there)|will\\s+(?:appear|show))\\b`,
    'i',
  ),
  /\byou(?:'ll|\s+will|\s+should)?\s+(?:now\s+)?see\s+(?:the|a|an)\s+[^.!?\n]{1,80}/i,
];

const DECIDED =
  /(?<![\p{L}\p{N}_])(?:chốt|quyết\s+định|đã\s+quyết)(?![\p{L}\p{N}_])|\b(?:i|we)(?:'ve|\s+have)?\s+(?:decided|chosen|settled)\b|\b(?:it|this|that)\s+(?:is|was)\s+decided\b/iu; // i18n-allow: the Vietnamese words of a decision

export function screenClaimIn(text: string): string | null {
  for (const sentence of text.split(/(?<=[.!?…\n])/u)) {
    if (/\?\s*$/u.test(sentence)) continue;
    for (const form of SCREEN_CLAIMS) {
      const found = form.exec(sentence);
      if (found && !DECIDED.test(sentence.slice(0, found.index))) return found[0].trim();
    }
  }
  return null;
}

const CORRECTIONS: readonly RegExp[] = [
  new RegExp(
    `${START}(?:xin\\s+)?(?:sửa\\s+lại|đính\\s+chính|nói\\s+lại\\s+cho\\s+đúng)(?![\\p{L}\\p{N}_])|${START}em\\s+(?:đã\\s+)?(?:nhầm|nói\\s+sai|báo\\s+sai)(?![\\p{L}\\p{N}_])`, // i18n-allow: the Vietnamese phrasing being recorded
    'iu',
  ),
  /\b(?:correction:|(?:let me correct|I was wrong|I misspoke|to correct my (?:last|earlier|previous))\b)/i,
];

export function correctionIn(text: string): string | null {
  for (const form of CORRECTIONS) {
    const found = form.exec(text);
    if (found) return found[0].trim();
  }
  return null;
}

const WORKAROUNDS: readonly RegExp[] = [
  /\?[\w-]+=[\w-]+[^.!?\n]{0,60}?(?:thanh\s+địa\s+chỉ|address\s+bar|(?<![\p{L}\p{N}_])URL(?![\p{L}\p{N}_]))/iu, // i18n-allow: the Vietnamese phrasing being recorded
  /(?:thanh\s+địa\s+chỉ|address\s+bar)[^.!?\n]{0,60}?\?[\w-]+=[\w-]+/iu, // i18n-allow: the Vietnamese phrasing being recorded
  /\b(?:add|append|type)\s+[`'"“]?\?[\w-]+=[\w-]+/i,
  new RegExp(`${START}(?:thêm|gõ|nhập)\\s+[\`'"“]?\\?[\\w-]+=[\\w-]+`, 'iu'), // i18n-allow: the Vietnamese phrasing being recorded
];

export function workaroundIn(text: string): string | null {
  for (const form of WORKAROUNDS) {
    const found = form.exec(text);
    if (found) return found[0].trim();
  }
  return null;
}
