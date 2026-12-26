// The lines core once posted in a person's thread on its own; no path posts one now (ISS-2111 c16).
const RETIRED = [
  'Trợ lý hiện chưa hoạt động', // i18n-allow: the retired offline line
  'Trợ lý gặp sự cố nên chưa trả lời', // i18n-allow: the retired turn-failed line
  'Trợ lý đang gặp sự cố nên chưa trả lời', // i18n-allow: the retired still-queued line
];

export const isRetiredCoreLine = (text: string): boolean =>
  RETIRED.some((line) => text.startsWith(line));
