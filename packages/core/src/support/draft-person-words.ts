const MESSAGE_ID_RE =
  /(?<![A-Za-z0-9])(?=[A-Za-z0-9]*\d)(?=[A-Za-z0-9]*[a-z])(?=[A-Za-z0-9]*[A-Z])[A-Za-z0-9]{17}(?![A-Za-z0-9])/g;

const UTC_TIME_RE =
  /\b\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?\s?(?:Z\b|UTC\b|GMT\b)|\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/g;

// biome-ignore format: the Vietnamese words stay on the one line the language directive covers
const VI = { other: 'tôi|tớ|tui|babo', we: 'bọn|chúng|tụi', me: 'mình', lead: 'dạ|vâng|ok|okay|ừ', tense: 'đã|sẽ|đang|vừa|xin', call: 'ơi' }; // i18n-allow: the voices refused (ISS-2111 c19); 'mình' quoted, in a question or after của/bên may be the reader, never flagged

const OTHER_VOICE_RE = new RegExp(`(?<![\\p{L}])(?:${VI.other})(?![\\p{L}])`, 'giu');
const WE_ME_RE = new RegExp(`(?<![\\p{L}])(?:${VI.we})\\s+${VI.me}(?![\\p{L}])`, 'giu');
const OPENING_ME_RE = new RegExp(
  `^(?:(?:${VI.lead})\\s*,?\\s*)?(${VI.me})(?![\\p{L}])(?!\\s+${VI.call})`,
  'iu',
);
const CLAUSE_ME_RE = new RegExp(`,\\s*(${VI.me})\\s+(?:${VI.tense})(?![\\p{L}])`, 'iu');
const QUOTE_RE = /\u201c[^\u201d]*\u201d|"[^"]*"|\u00ab[^\u00bb]*\u00bb/gu;

function speakerMeIn(text: string): string[] {
  const own = text.replace(QUOTE_RE, ' ');
  const found = [...own.matchAll(WE_ME_RE)].map((m) => m[0]);
  for (const sentence of own.split(/(?<=[.!?\u2026\n])/u).map((s) => s.trim())) {
    if (sentence.endsWith('?')) continue;
    const hit = sentence.match(OPENING_ME_RE) ?? sentence.match(CLAUSE_ME_RE);
    if (hit?.[1]) found.push(hit[1]);
  }
  return [...new Set(found)];
}

const quoted = (re: RegExp, text: string) => [...new Set([...text.matchAll(re)].map((m) => m[0]))];

function inVietnam(written: string): string {
  const [h, m] = (written.match(/(\d{1,2}):(\d{2})(?!.*\d{1,2}:\d{2})/) ?? []).slice(1).map(Number);
  const hour = ((h ?? 0) + 7) % 24;
  const nextDay = (h ?? 0) + 7 >= 24 ? ', the next day' : '';
  return `"${String(hour).padStart(2, '0')}:${String(m ?? 0).padStart(2, '0')} (UTC+7)"${nextDay}`;
}

export function personWordsIn(text: string): string[] {
  const flags: string[] = [];
  const ids = quoted(MESSAGE_ID_RE, text);
  if (ids.length > 0) {
    flags.push(
      `a message id to a person: ${ids.map((q) => `"${q}"`).join(', ')}; quote what the message said, or link it`,
    );
  }
  const times = quoted(UTC_TIME_RE, text);
  if (times.length > 0) {
    flags.push(
      `a time in UTC: ${times.map((q) => `"${q}" is ${inVietnam(q)}`).join(', ')}; write it in Vietnam time (UTC+7) as given here`,
    );
  }
  const voices = [...quoted(OTHER_VOICE_RE, text), ...speakerMeIn(text)];
  if (voices.length > 0) {
    flags.push(
      `another voice: ${voices.map((q) => `"${q}"`).join(', ')}; this account speaks as "em" alone and never names itself`,
    );
  }
  return flags;
}
