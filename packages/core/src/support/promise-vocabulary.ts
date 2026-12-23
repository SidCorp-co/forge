const words = (...alts: string[]) =>
  new RegExp(`(?<![\\p{L}\\p{N}])(?:${alts.join('|')})(?![\\p{L}\\p{N}])`, 'iu');

export const PROMISE = words(
  '(?:em|mình|tôi|bot|chúng em|bên em)(?: [\\p{L}]+){0,3} (?:làm|lam|xử lý|sửa|gửi|xong|chạy|triển khai|bắt đầu|hoàn thành|đưa|báo)', // i18n-allow: how a promise or a wait is said in Vietnamese
  '(?:dời|lùi|hoãn|để|hẹn|chuyển|xếp)(?: [\\p{L}]+){0,4} (?:đến|sang|tới|vào|ngày)', // i18n-allow: how a promise or a wait is said in Vietnamese
  "(?:i|we)(?: will|'ll| am going to| are going to)",
  'will be (?:done|built|shipped|fixed|sent|ready|deployed|released|started)',
  '(?:held|deferred|moved|scheduled|queued|postponed|pushed|planned)(?: [\\p{L}]+){0,3} (?:to|until|for)',
  '(?:done|ready|shipped|fixed) (?:by|on)',
);
export const WAIT = words(
  'chờ', // i18n-allow: how a promise or a wait is said in Vietnamese
  'đợi', // i18n-allow: how a promise or a wait is said in Vietnamese
  'phụ thuộc', // i18n-allow: how a promise or a wait is said in Vietnamese
  'bị chặn', // i18n-allow: how a promise or a wait is said in Vietnamese
  'sau khi',
  'khi nào', // i18n-allow: how a promise or a wait is said in Vietnamese
  'wait(?:s|ing)? (?:on|for)',
  'blocked (?:by|on)',
  'depends on',
  'pending',
  'after',
  'once',
  'until (?:the|he|she|they)',
  '(?:to|until) [\\d/-]+,? (?:for|because of|due to)',
);
export const NO_WAIT = words(
  'nothing (?:blocks|holds|is blocking)',
  'not (?:blocked|waiting)',
  'không (?:có gì |gì |bị )?(?:chặn|chờ|đợi)', // i18n-allow: how a promise or a wait is said in Vietnamese
);
export const TOMORROW = words('(?:ngày|sáng|chiều|tối) mai', 'tomorrow'); // i18n-allow: how a promise or a wait is said in Vietnamese
export const DATE_CUE = words(
  'by|on|until',
  'ngày|hôm|đến|tới|sang|trước|vào', // i18n-allow: how a promise or a wait is said in Vietnamese
);
