// What a message says, read from the words alone (English and Vietnamese), so every sink answers alike:
// the cues are pure functions of the text and of nothing a store holds. The value of a secret and the
// text are never returned, only the name of the cue that fired.

const L = String.raw`(?<![\p{L}\p{N}_])`;
const R = String.raw`(?![\p{L}\p{N}_])`;
const word = (alts: string, flags = 'iu') => new RegExp(`${L}(?:${alts})${R}`, flags);

const PRONOUN = String.raw`(?:i|we|you|he|she|they|it|this|that|these|those|the|a|an|there|anyone|anybody|someone|my|our|your|their|any)`;

const QUESTION_CUES: readonly [string, RegExp][] = [
  ['wh-word', new RegExp(`(?:^|[.!?\\n]\\s*)${L}(?:who|whom|whose|what|when|where|why|how|which)${R}`, 'iu')],
  ['auxiliary-opener', new RegExp(`(?:^|[.!?\\n]\\s*)${L}(?:can|could|should|would|will|shall|may|is|are|was|were|do|does|did|has|have|am)\\s+${PRONOUN}${R}`, 'iu')],
  ['asks-to-be-told', word(String.raw`tell\s+me|let\s+me\s+know|any\s+idea|anyone\s+know|i\s+wonder|wondering\s+(?:if|whether|who|what|when|how)|need\s+to\s+know|can\s+you\s+tell`)],
  ['vi-wh-word', word(String.raw`ai|gì|nào|đâu|bao\s+giờ|bao\s+lâu|bao\s+nhiêu|khi\s+nào|tại\s+sao|vì\s+sao|như\s+thế\s+nào|thế\s+nào|làm\s+sao|sao`)],
  ['vi-asks-to-be-told', word(String.raw`cho\s+(?:tôi|mình|em|anh|chị|tớ)\s+hỏi|cho\s+biết|nói\s+giúp|bảo\s+giúp|hỏi\s+chút|xin\s+hỏi`)],
  ['vi-yes-no', /(?<![\p{L}\p{N}_])có(?![\p{L}\p{N}_])[^.!?\n]*(?<![\p{L}\p{N}_])(?:không|chưa|hay\s+không)\s*$/imu],
];

const RULING_CUES: readonly [string, RegExp][] = [
  ['decided', word(String.raw`(?:i|we|owner|management|boss)\s+(?:have\s+|has\s+|just\s+)?(?:decided|decide|approved?|agreed?|ruled?|settled)|decision|final\s+answer|it'?s\s+(?:final|settled|decided|approved)`)],
  ['standing-rule', word(String.raw`from\s+now\s+on|going\s+forward|policy|(?:is|are)\s+(?:now\s+)?(?:approved|required|mandatory|forbidden|not\s+allowed)|must\s+(?:always|never)|never\s+again`)],
  ['vi-decided', word(String.raw`quyết\s+định|chốt|đã\s+duyệt|thống\s+nhất|đồng\s+ý|kể\s+từ\s+(?:nay|giờ)|từ\s+(?:nay|giờ)|bắt\s+buộc|quy\s+định|không\s+được\s+phép|cấm`)],
];

const FOLLOW_UP_CUES: readonly [string, RegExp][] = [
  ['continues', new RegExp(`^\\s*(?:and|also|but|so|then|plus|btw|re:|ok|okay|yes|yeah|no|nope|sure|thanks|thank\\s+you|following\\s+up|any\\s+update|update\\s+on|as\\s+for|regarding\\s+(?:that|this|the\\s+above)|about\\s+(?:that|this|the\\s+above)|still)${R}`, 'iu')],
  ['vi-continues', new RegExp(`^\\s*(?:còn|và|thêm|ngoài\\s+ra|vẫn|cập\\s+nhật|về\\s+vụ|vụ\\s+đó|tiếp\\s+theo|vâng|dạ|ừ|ok|đúng|cảm\\s+ơn)${R}`, 'iu')],
  ['refers-back', word(String.raw`as\s+(?:i\s+)?(?:said|mentioned|discussed)|earlier|the\s+above|that\s+(?:one|issue|order|request)|như\s+(?:đã\s+nói|trên|vừa\s+rồi)|hồi\s+nãy|lúc\s+nãy|ở\s+trên|vụ\s+(?:trên|này|đó)`)],
];

const ROUTING_CUES: readonly [string, RegExp][] = [
  ['route-to', word(String.raw`(?:please\s+)?(?:route|forward|hand|pass|send|escalate|assign|redirect)\s+(?:this\s+|it\s+|that\s+)?(?:to|over\s+to)|for\s+(?:the\s+)?[\p{L}]+\s+team|cc|attn|ping\s+@\S+|ask\s+@\S+`)],
  ['mentions-someone', /(?<![\p{L}\p{N}_])@[\p{L}\p{N}_.-]{2,}/u],
  ['vi-route-to', word(String.raw`chuyển\s+(?:cho|sang|qua)|giao\s+cho|nhờ\s+(?:bên|team|bộ\s+phận|anh|chị|em)|báo\s+(?:cho|bên)|gửi\s+(?:cho|sang)|bộ\s+phận|phòng\s+\p{L}+`)],
];

const SECRET_LABEL = String.raw`password|passwd|pwd|pass|secret|api[_ -]?key|access[_ -]?key|token|otp|pin|mật\s*khẩu|mật\s*mã|mk|mã\s*(?:pin|otp|bí\s*mật|xác\s*thực)|kh[oó]a\s*api|khoá\s*api|khóa\s*api`;
const LABELLED_SECRETS: readonly RegExp[] = [
  new RegExp(`${L}(?:${SECRET_LABEL})\\s*[:=]\\s*\\S{4,}`, 'iu'),
  new RegExp(`${L}(?:${SECRET_LABEL})\\s+(?:là|is)\\s+(?=\\S*\\d)\\S{4,}`, 'iu'),
];
export const labelledSecret = (text: string): boolean => LABELLED_SECRETS.some((re) => re.test(text));

const firstCue = (cues: readonly [string, RegExp][], text: string): string | null =>
  cues.find(([, re]) => re.test(text))?.[0] ?? null;

export interface Cues {
  question: string | null;
  ruling: string | null;
  followUp: string | null;
  routing: string | null;
}

/** The cue each kind of meaning fired on, or null; a question is never also read as a ruling by its words. */
export function cuesOf(text: string): Cues {
  const question = text.includes('?') ? 'question-mark' : firstCue(QUESTION_CUES, text);
  return {
    question,
    ruling: question ? null : firstCue(RULING_CUES, text),
    followUp: firstCue(FOLLOW_UP_CUES, text),
    routing: firstCue(ROUTING_CUES, text),
  };
}
